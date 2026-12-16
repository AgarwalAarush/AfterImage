# Research practice

Open **Practice** from For you or Library, or use **Start recall** below a paper’s study guide. Existing arXiv import, reading kits, PDF and paper chat still provide the reading step. No paper is automatically enrolled in a deck.

## Routine

| When | What to do |
| --- | --- |
| After reading | Spend 5–10 minutes reconstructing motivation, prior work, insight, mechanism, evidence, limitations, connections and ideas. Leave gaps blank. Ask for a critique, check its sources and save useful suggestions. |
| Each morning | Review up to 20 due cards at a time. Reveal the answer before grading. An approximate 15-minute session can be continued if more cards are due. |
| Weekly | Start a technical interview on selected papers. Give an answer, defend a tradeoff, work through follow-ups and finish the session to reset the reminder. |
| Monthly | Pick two or more papers and a theme. Compare assumptions, make a prediction and design an experiment to distinguish explanations. |
| Occasionally | Request an implementation exercise. Work locally and submit an approach or snippet for feedback. The tutor cannot execute code. |

Select **Reference** for papers worth finding again. **Understand** and **Master** request 3–7 challenging card suggestions after recall. Review, edit and accept the ones worth keeping. A valid source ID and a matching passage are required for each suggestion. Those checks establish provenance. They cannot establish the correctness of an inference. Too little saved evidence or malformed card output can yield a critique without suggestions. Use a prepared reading kit for the best coverage. A missed Library quiz question can be added explicitly with its reviewed explanation.

Keep your own explanation, equations, tradeoffs and open questions under **Concepts**. Use **New concept** on a paper to start a linked entry. Search by concept in Papers, or by paper title in Concepts. Links between concepts work in both directions. **Interview me** and **Compare linked papers** preselect the papers attached to a concept. Review or change the selection before starting. Private note text stays out of the request.

The weekly and monthly buttons open the relevant setup. Interview suggestions prioritize papers with recent Again or Hard grades and less practice. Synthesis also looks for shared concepts and topics. If you have studied just one paper, synthesis can suggest a second from the rest of the library. Search **History** by title, focus, your questions or the tutor’s answers. Numbered citations open the corresponding arXiv passages.

Use Space to start and reveal cards and 1 through 4 to grade them. Keyboard shortcuts leave focused controls and text fields alone. Dictation requires browser speech recognition and microphone permission. The browser may send audio to a transcription service. AfterImage receives text only. Unsubmitted recall drafts and the dictation preference are browser-local.

## Scheduling

The first card is due one day after creation. Good grades target cumulative days 1, 3, 7, 14, 30, 60 and 120, then repeat every 60 days. Gaps start from the actual review time. Again schedules a ten-minute retry and restarts the sequence. Hard shortens the current gap. Easy skips a step. Each card stores the last grade, time and next due date. Retention is a rough time-decay indicator relative to the scheduled interval, with no estimate before review. The app shows due work when opened. It sends no external notifications.

## Data boundaries

- The authenticated, same-origin practice API uses the signed bridge's learning action. The SQLite practice_items and practice_version tables live in the existing library database. The ordinary library snapshot, generation jobs, recommendations, Documents and legacy exports remain separate. Home and Library only request a due count. Practice reads pages bound to one revision. Edits, linked-record cleanup and grades are transactional. A stale revision prompts a reload. Never auto-replay an uncertain write.
- Learning turns share the assistant's lease, rate limits, wake listener and tool-disabled model runtime. Their conversations are separate from ordinary paper and lesson chat. Only protocol 2 workers advertising learning-v1 may claim them. History removal affects the practice record. The assistant retains its own private turn and evidence records.
- The first tutor request ID also identifies the practice session. Queueing the turn and writing its pending History entry share a transaction. Closing the page cannot orphan an accepted turn. The worker applies a reply only to the matching pending request. A late completion cannot resurrect a deleted entry. Follow-ups and edits check the saved session timestamp. A lost response triggers a lookup before any manual retry. Status reads may reconcile expired turns and therefore have no transport retries. Reload old tabs after the upgrade.
- The tutor takes up to 12 papers, bounded primary excerpts, up to six preceding turns and the user's focus. It can use up to 12 prior completed paper questions and six recent difficult card prompts from the selected papers within 90 days. Earlier questions are personalization signals. They cannot supply scientific evidence. Private concept notes, answers to flashcards, unrelated chats and uploaded documents are excluded.
- The starter catalog contains editorial summaries. Practice excludes these from primary evidence. Missing passages may be fetched from canonical arXiv pages under a shared deadline. Only saved passages support card generation. Citations distinguish papers by source alias. The regular generation worker asks authors and reviewers to make future quiz questions understandable in isolation. Existing reviewed materials are untouched.

## Verification and release

1. Run the learning, assistant and signed storage tests with Node and tsx. Run npm test, npm run typecheck and npm run build -- --webpack. The five-minute idle wake test is opt-in through AFTERIMAGE_WAKE_SOAK=1. Use synthetic records for verification.
2. Keep release on hold until the current workspace and Subjects presentation bindings have the required independent acceptance. Prior owner exceptions are exact-source receipts for earlier releases. Verify the desktop flow on MacServer in an isolated profile, including Light/Dark at both review widths, keyboard review, dictation consent and fallbacks, navigation during generation, and re-opening history. Audit output traces for private data.
3. Before rollout, let active work finish. Stage the exact reviewed bridge sources and dependencies on MacServer. The assistant storage installer lists required files and expects release.sha256 with paths relative to the staged root. Preserve the isolated service identity, existing wake configuration and private local backups. Rehearse restoration, install the compatible bridge, check the signed practice summary, then deploy the authenticated web/API and promptly switch idle assistant and generation workers to the same release. Include src/lib/learning-ai.ts with the assistant worker. Confirm the wake listener, ordinary chat, practice, and a post-release local backup restore.
4. Never roll the database back to discard new learning or chat data. Stop new submissions and drain active work before any code rollback. Retain a learning-aware bridge while learning turns exist so older workers cannot claim those turns.

## Local verification on December 15, 2026

The initial integrated checkout passed TypeScript and 422 regular tests. The separately enabled five-minute wake test passed with a single connection, no idle API requests and 13 ms from fixture enqueue to completion. That measures queue overhead with a synthetic answer, not AI latency.

Real model checks used public Mixtral and LoRA paper excerpts in isolated storage. The tutor corrected an intentional confusion between stored and active experts. Five suggested cards passed the source checks and were saved. A follow-up challenged a mistaken inference-bandwidth claim. The actual worker loop also returned a cited top-2 routing implementation exercise and a synthesis citing both papers. Both transcripts survived a practice API round trip. These are smoke tests, not a scientific evaluation of generated content.

In a second test, an isolated MacServer browser drove the Practice UI against a temporary local SQLite fixture and the real assistant worker. After leaving during recall, History showed the pending session and then the completed critique. Six source-checked Mixtral cards were accepted and scheduled for the following day. A technical interview requested a probability derivation and responded to the answer with a follow-up about designing a controlled experiment. Searching the answer, reopening the discussion and finishing it moved the reminder seven days out. Keyboard grading, linked concepts, math rendering and light/dark layouts at both desktop widths were checked. Simulated speech events exercised consent, late results, stopping on tab change and the typing-only fallback. No microphone audio was captured.

A diagnostic webpack compile completed with warnings in Next’s bundled Babel dependencies, including unresolved regenerate-unicode-properties. Compiled HTTP checks passed for authentication, write origins, saving, stale revisions, summary counts and tutor lookups. The 33 output traces contained no private directories, credentials or SQLite files.

The ordinary production prebuild stopped at the Subjects audit. All 100 lessons and 203 figures were present, but 14 mechanisms lacked approval for the changed workspace. The reader core digest still matches the earlier PDF release. The integration digest changed. The previous owner exception does not apply. The MacServer fixture checks do not replace the independent Subjects review. Dia was unavailable on MacServer and the server refused a temporary directory on its nearly full data volume. Browser tests used a disposable RAM volume. No production approval, service or data was changed.
