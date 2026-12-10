# Phase 4 — Learning notes

**Threshold alerts.** The simplest kind of alerting, and the one most teams start with: "tell me
when there are at least N lines matching X within M minutes". Unlike the anomaly detector it knows
nothing about what is normal; you decide the number. That makes it predictable ("why did it fire?
because 27 ≥ 20") but it needs tuning by hand. Analogy: a smoke alarm with a fixed sensitivity,
versus the anomaly detector, which is more like a doctor noticing your heart rate is unusual _for
you_.

**Why a rule reuses the search syntax.** A rule is "a saved search plus a number". Reusing the
search parser means one parser, one set of tests and one syntax for the user to learn. The rule's
window replaces `from:`/`to:`, so those are rejected. Every value the user typed still goes into SQL
as a bound parameter (`$4`, `$5` …), never as text, so a rule cannot inject SQL.

**Cool-down.** Without it a rule that crosses its threshold at 10:00 would fire again at 10:01,
10:02 … for the whole incident. After firing, a rule stays quiet for `cooldown_minutes`. The
evaluator is also _idempotent_: running it twice for the same moment cannot fire twice, because a
unique index on `(rule_id, window_end)` rejects the duplicate row. Idempotent means "doing it again
changes nothing", which is what you want from anything a scheduler might retry.

**Data time vs wall-clock time.** The evaluator, like the detector, receives `now` as an argument
instead of reading the clock. Tests can then say "pretend it is 10:02" and the replay script can
re-run a whole hour of old data minute by minute. Analogy: replaying a recorded football match and
pausing it at any minute, instead of only being able to watch it live.

**Embeddings.** An embedding is a list of numbers (here 384 of them) that represents the meaning
of a piece of text, produced by a small neural network. Texts with similar meaning get lists that
point in a similar direction. Analogy: giving every book a position in a huge library where books
on similar topics end up on nearby shelves; "find similar" becomes "look at the neighbouring
shelves". We embed each _template_ (`payments: timeout calling downstream payment processor`), not
every log line: there are a few dozen templates but millions of lines.

**all-MiniLM-L6-v2 and Transformers.js.** MiniLM is a small, free sentence-embedding model (about
23 MB). Transformers.js runs it inside Node on the CPU via the ONNX runtime, so there is no Python,
no GPU and no paid API. It downloads the model once from Hugging Face and then works offline.

**The hashing embedder (fallback).** If the model cannot load (for example on the first run
without internet), the worker uses a _feature-hashing_ embedder instead: each word and three-letter
chunk of the text is hashed to one of the 384 positions and adds +1 or −1 there. It needs no model
and is deterministic, which is also why tests and CI use it. Its weakness: it only knows spelling.
"timeout" and "deadline exceeded" share nothing, while MiniLM knows they are related. The model
name is stored next to every vector because numbers from two different embedders are not
comparable; that would be like comparing a temperature in °C with one in °F.

**Cosine similarity.** To compare two embeddings we look at the angle between them, not their
length. Cosine similarity is 1 when they point the same way, 0 when unrelated. Because our vectors
are normalised to length 1, it is just the sum of the element-by-element products. pgvector's
`<=>` operator returns cosine _distance_, which is `1 − similarity`, so "most similar" is
`ORDER BY embedding <=> target LIMIT 5`.

**pgvector and HNSW.** pgvector is a Postgres extension that adds a `vector` column type and the
distance operators. Comparing a target with every stored vector is fine for thousands of rows, but
slow for millions. An HNSW index ("hierarchical navigable small world") is a graph where each
vector is linked to some of its neighbours, in several layers from coarse to fine; a search starts
at the coarse top layer and walks towards closer and closer neighbours. Analogy: finding a house by
first flying to the right city, then driving to the right street, then walking to the door. It is
_approximate_: very fast, and almost always finds the true nearest neighbours, but not guaranteed.
At this project's size Postgres may simply scan the table; the index is there so it scales.

**Incidents.** Anomalies are single facts ("this template spiked"). Several of them usually belong
to one event: a bad deploy may cause a new error template _and_ a spike in timeouts at the same
time. The worker groups anomalies that are within `INCIDENT_MERGE_GAP_MINUTES` (5) of each other
into one incident. The incident's embedding is the average of its templates' embeddings
(re-normalised), so an incident "about" payment timeouts lands near other incidents about payment
timeouts.

**Why embeddings run in the worker, not during ingest.** Ingest is the hot path (every log line
goes through it) and it already got slower in Phase 3. A new template is rare, and a few minutes'
delay in its embedding costs nothing, so the worker does it in batches.
