# Evaluation

How well the bot tells what an item is about, measured on a small hand-labelled set.

## The set

61 items (`test/fixtures/eval/items.json`). 59 are synthetic, written for this project in the style of
the bot's sources; they are not real articles. The other two, b1 and b2, are low-value pages the bot
filters out before analysis (src/core/lowValue.ts): a sportsbook's odds listing, taken from a real
Google News result for germany that Claude had judged on-topic, and a market-report press release. They cover nine topics, one or more of each type
(src/core/topicType.ts): six software topics (react, rust, kubernetes, postgresql, python,
webassembly), germany (news), zelda (gaming) and jwst (science). 4 of the germany items are about
places inside Germany that don't name it (Berlin, Saxony-Anhalt, Munich Airport, the Port of
Hamburg). 17 are deliberate look-alikes that share the topic's word but are not about it
("markets react", "rust on cars", "a python in Florida", "a town called New Germany", "Zelda
Williams", "JWST Logistics").

Each item is labelled with:
- **about the topic?** Is it about the topic: the software technology, the country, the game
  series, the telescope?
- **entities:** the named things a reader would expect in the entity graph.

The labels are mine (drafted by Claude Code) and are open to argument: k2 and y3 below are
labelled as being about Kubernetes and Python although they never name them.

## Method

- **Entities:** micro-averaged precision and recall against the labels. Names match ignoring
  case and punctuation ("Node.js" = "nodejs"), with no partial credit.
- **Relevance:** precision and recall of "about the topic", plus accuracy over all 61 items.
  b1 and b2 are filtered, so they count as judged off-topic and are left out of entity scoring.
- **Approaches compared:**
  - *heuristic / keyword:* what the bot did before M3: phrase extraction, and the topic word
    appearing in the title or text.
  - *Claude:* `claude-haiku-5-5`. Each topic is classified once (`src/llm/topicType.ts`:
    tech, news, gaming, science or other, with its other names, e.g. "james webb space
    telescope" for jwst, "deutschland" and its Arabic name for germany). Each item is analyzed
    once (`src/llm/analyze.ts`: typed entities, and the technologies it is about). An item is
    about the topic if the topic is among its technologies, or if an entity is the topic or one
    of its other names, judged by type:
    - *tech:* an entity other than TECH (TECH entities are left to the technologies, which
      leave out passing mentions); an item from a tag feed (DEV, Lobsters) for which Claude lists
      no technologies at all keeps the feed's tag, which changes no result on this set;
    - *news:* any entity; for a region, also a PLACE entity inside it, asked once per (region,
      place) and cached (`src/llm/places.ts`);
    - *gaming, science, other:* any entity, or a game, project, event or technology whose name
      contains the topic as a word ("The Legend of Zelda: Tears of the Kingdom"); people and
      organizations must be equal ("Zelda Williams" is not zelda).
  - *embedding:* cosine similarity between the item and the topic with the local
    all-MiniLM-L6-v2 model, threshold 0.3 (not tuned on this set). The topic is embedded with
    its other names and what topics of its type are about ("news, current affairs, politics,
    society"). The bot uses it only for items Claude did not analyze (no key, or the budget is
    used up).

Claude's answers were recorded once with the real API (59 analyses, 9 topic classifications and 16 place checks, $0.0067 in total) and are
replayed from `test/fixtures/llm`, so the numbers are reproducible without a key:

```bash
docker compose up -d postgres redis
PG_URL=postgres://postgres:postgres@localhost:55432/synapse REDIS_URL=redis://localhost:56379 npm run eval
```

### The CI gate

`npm run eval:gate` (`scripts/evalGate.ts`, the `eval` job in CI) runs the same evaluation without the
embedding row and compares six scores of Claude's analysis with the stored baseline in
`src/eval/baseline.json`: entity precision, recall and F1, and relevance precision, recall and
accuracy. The build fails if any drops more than 2 points; the table goes on the run's summary page.

| Score | Baseline (61 items, 2026-12-24) |
|---|---|
| Entity precision | 87.3 |
| Entity recall | 89.0 |
| Entity F1 | 88.1 |
| Relevance precision | 100.0 |
| Relevance recall | 95.1 |
| Relevance accuracy | 96.7 |

A change to a prompt needs new recordings (`scripts/recordLlm.ts`), so the gate measures the new
prompt's real answers. When the scores rise, or the set grows, store them with
`npm run eval:gate -- --update` and commit the baseline. `test/integration/eval.test.ts` also keeps
coarse floors (entity F1 at least 80%, relevance accuracy at least 90%).

## Results

| Entities | precision | recall | F1 |
|---|---|---|---|
| heuristic | 10% | 75% | 17% |
| Claude | 87% | 89% | 88% |

| Relevance | precision | recall | F1 | accuracy |
|---|---|---|---|---|
| keyword | 65% | 78% | 71% | 57% |
| Claude | 100% | 95% | 98% | 97% |
| embedding | 91% | 71% | 79% | 75% |

- The heuristic finds most names but buries them in phrases ("Running SQLite", "browser with"),
  so 9 in 10 of its entities are noise.
- Keyword matching lets 16 of the 17 look-alikes through.
- Claude classifies all nine topics correctly and rejects all 17 look-alikes. Its two misses are k2 (Helm vs Kustomize) and y3 (FastAPI
  vs Django Ninja): it lists the tools but not Kubernetes or Python, which the items never name.
- germany: when only technologies counted, Claude's judgement rejected every item about Germany.
  Counting entities kept those naming Germany; the place checks add those naming only a place
  inside it (g5, g9–g11). Places that share the name (New Germany, Minnesota), former states (East
  Germany) and things named after it (a German shepherd) stay out.
- Embeddings are a reasonable fallback, but a fixed threshold is blunt: short items about WASI
  or pgvector score low, and "rust on cars" scores 0.40. Topics are embedded as software topics,
  so news about Germany scores low too (g3, g4, g5 at 0.26), and places inside it lower still.

## Story pairs

`test/fixtures/eval/story-pairs.json` holds article pairs labelled as the same story or not, with
their similarity measured with the bot's model. The test runs the grouping rule on each, with
Claude's entities and same-event answers replayed:

| id | topic | same story? | similarity | articles | grouped |
|---|---|---|---|---|---|
| p1 | germany | **no** (must not merge) | 0.569 | "Germany Names U-18 National Team For Women's World Championships" / "Germany Announces Roster For 2027 World Juniors" | no (Claude) |
| p2 | germany | yes | 0.935 | the U-18 article from The Hockey News / from Yahoo | yes (alike) |
| p3 | react | yes | 0.714 | "React 20 ships a compiler that removes most useMemo calls" / "Notes on the React 20 release" | yes (Claude) |
| p4 | react | yes | 0.742 | "React Compiler is now on by default in React 20" / "Notes on the React 20 release" | yes (Claude) |

p1 merged in the live germany digest on 2026-12-24: its articles share only Germany (a place and
the topic) and each one's publisher. The React pairs share only React, the topic, so shared
entities alone would have split them too; Claude's same-event answer decides these.

## Labelled items

| id | topic | about the topic? | title | labelled entities |
|---|---|---|---|---|
| r1 | react | yes | React 20 ships a compiler that removes most useMemo calls | React, React Compiler, Meta |
| r2 | react | yes | Migrating a Next.js app from the pages router to the app router | Next.js, React Server Components, React |
| r3 | react | **no** | Stock markets react to surprise interest rate cut | – |
| r4 | react | yes | Why we moved from React Native to Kotlin Multiplatform | React Native, Kotlin Multiplatform |
| r5 | react | **no** | How fans react to the final season of the hit fantasy series | – |
| r6 | react | yes | tanstack/router: type-safe routing for React | TanStack Router, React |
| r7 | react | **no** | Chemists show how enzymes react under extreme pressure | Nature |
| r8 | react | yes | Show HN: I rebuilt our dashboard with Preact and cut the bundle by 70% | Preact, React |
| r9 | react | yes | Testing React components with Vitest and Testing Library | React, Vitest, Testing Library, jsdom |
| r10 | react | **no** | Lawmakers react to new EU rules on AI transparency | EU, AI Act |
| u1 | rust | yes | Linux 7.2 merges the first Rust-written filesystem driver | Linux, Rust |
| u2 | rust | **no** | How to remove rust from your car before winter | – |
| u3 | rust | yes | Async Rust without Tokio: a look at smol and embassy | Rust, Tokio, smol, Embassy |
| u4 | rust | yes | astral-sh/uv: an extremely fast Python package manager, written in Rust | uv, Astral, Python, Rust, pip |
| u5 | rust | yes | The Rust Foundation announces a new security initiative | Rust Foundation, Rust, crates.io |
| u6 | rust | **no** | Rust Belt towns bet on battery factories | Ohio, Pennsylvania |
| u7 | rust | yes | Writing a CLI in Rust with clap and anyhow | Rust, clap, anyhow |
| u8 | rust | **no** | Wheat rust fungus threatens harvests in East Africa | Kenya, Ethiopia, East Africa |
| k1 | kubernetes | yes | Kubernetes 1.36 graduates in-place pod resize to stable | Kubernetes |
| k2 | kubernetes | yes | We replaced our Helm charts with Kustomize and regret nothing | Helm, Kustomize, Kubernetes |
| k3 | kubernetes | yes | KubeCon Europe 2027 schedule announced | KubeCon Europe, CNCF, Amsterdam, Kubernetes |
| k4 | kubernetes | yes | Running a homelab on k3s with three Raspberry Pis | k3s, Raspberry Pi, Longhorn, Traefik, Kubernetes |
| k5 | kubernetes | **no** | Greek ship captain, or kubernetes, honoured in maritime museum | Syros |
| k6 | kubernetes | yes | kubernetes-sigs/kind: run local Kubernetes clusters in Docker | kind, Kubernetes, Docker |
| p1 | postgresql | yes | PostgreSQL 19 adds native temporal tables | PostgreSQL |
| p2 | postgresql | yes | Vector search in Postgres with pgvector and HNSW indexes | PostgreSQL, pgvector, HNSW |
| p3 | postgresql | yes | Why Uber moved from Postgres to MySQL, revisited ten years later | Uber, PostgreSQL, MySQL |
| p4 | postgresql | yes | Supabase launches branching for Postgres databases | Supabase, PostgreSQL |
| p5 | postgresql | **no** | Post office queues grow as holiday parcels pile up | – |
| y1 | python | yes | Python 3.15 makes the free-threaded build the default | Python, GIL |
| y2 | python | **no** | Burmese python found in Florida home's air vent | Florida |
| y3 | python | yes | FastAPI vs Django Ninja for a new API in 2027 | FastAPI, Django Ninja, Django, Python |
| y4 | python | yes | pola-rs/polars: dataframes powered by a multithreaded query engine | Polars, Python, Rust, Apache Arrow |
| y5 | python | **no** | Monty Python reunion special announced for next spring | Monty Python |
| y6 | python | yes | Profiling Python with py-spy in production | py-spy, Python, Django |
| w1 | webassembly | yes | WebAssembly garbage collection lands in all major browsers | WebAssembly, WasmGC, Chrome, Firefox, Safari, Kotlin, Dart |
| w2 | webassembly | yes | Running SQLite in the browser with WASM and OPFS | SQLite, WebAssembly, OPFS |
| w3 | webassembly | yes | The WASI 0.3 preview adds native async | WASI, WebAssembly, component model |
| w4 | webassembly | yes | bytecodealliance/wasmtime: a fast and secure runtime for WebAssembly | Wasmtime, Bytecode Alliance, WebAssembly, WASI |
| w5 | webassembly | yes | Figma explains how it cut load times by moving the renderer to Wasm | Figma, WebAssembly, C++ |
| g1 | germany | yes | Germany's Bundestag passes the 2027 federal budget after a late-night vote | Germany, Bundestag, CDU |
| g2 | germany | yes | Thales opens a sovereign cloud region in Germany for public-sector customers | Thales, Germany, Frankfurt |
| g3 | germany | yes | Rail strike halts most long-distance trains across Germany | Germany, GDL, Deutsche Bahn, Munich, Hamburg |
| g4 | germany | yes | Germany awards 2.2 GW in its latest solar tender | Germany, Federal Network Agency |
| g5 | germany | yes | Berlin extends its rent cap to new-build flats | Berlin |
| g6 | germany | **no** | An East Germany-themed bar opens in Brooklyn | Brooklyn, Williamsburg, East Germany |
| g7 | germany | **no** | New Germany, Minnesota, votes to replace its 1950s water tower | New Germany, Minnesota |
| g8 | germany | **no** | German shepherd adoptions rise at Texas shelters | Texas, Houston, Austin |
| g9 | germany | yes | Saxony-Anhalt's state parliament passes a contested police law | Saxony-Anhalt, Magdeburg |
| g10 | germany | yes | Munich Airport gets approval for a third runway | Munich Airport, Bavaria |
| g11 | germany | yes | Port of Hamburg reports record container volumes for November | Port of Hamburg, Hamburg, HHLA, Red Sea |
| z1 | zelda | yes | Nintendo dates the next Legend of Zelda for Switch 2 | Nintendo, The Legend of Zelda, Nintendo Switch 2, Tears of the Kingdom |
| z2 | zelda | yes | Speedrunner finishes Breath of the Wild in under 24 minutes | Breath of the Wild |
| z3 | zelda | **no** | Zelda Williams to direct a horror film for A24 | Zelda Williams, A24, Vancouver |
| z4 | zelda | **no** | Zelda's Pizzeria opens a second location in Austin | Zelda's Pizzeria, Austin |
| j1 | jwst | yes | Webb telescope finds carbon dioxide in a distant exoplanet's atmosphere | James Webb Space Telescope, NASA, WASP-39b |
| j2 | jwst | yes | JWST spots massive galaxies that formed earlier than models predict | JWST, NIRCam |
| j3 | jwst | **no** | NASA delays the Artemis III Moon landing to 2028 | NASA, Artemis III, SpaceX, Starship |
| j4 | jwst | **no** | JWST Logistics opens a warehouse near Columbus, Ohio | JWST Logistics, Columbus, Ohio |
| b1 | germany | **no** (filtered) | Spain (DEZZY) v Germany (LAVA) Odds (FanDuel Sportsbook) | – |
| b2 | kubernetes | **no** (filtered) | Kubernetes Market Size, Share, Trends and Forecast 2026-2033 \| CAGR of 23.1% (openPR.com) | – |
