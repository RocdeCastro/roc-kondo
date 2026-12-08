# Roc Kondo: bote ordem nessa baixação (OpenWorker Harness SDK)

Local web app: type a folder (default `Downloads/`, relative to your user folder) and click **Organize**.

1. **Flatten**: every file in subfolders is moved to the folder root (name clashes become `name (1).ext`), then the emptied subfolders are removed.
2. **Personal-data scan** (in code, before the agent starts): text files, PDFs, and images or scanned PDFs (through local OCR) are checked for CPF, RG, CNH, passport, PIS/NIT, card numbers, bank branch/account, PIX keys and API keys (`sensitive.mjs`, `extract.mjs`). Matching files are marked `CONFIDENCIAL` in the listing.
3. **Organize**: an OpenWorker agent lists and reads files, creates category subfolders and moves every file into one. The UI lists each tool call live.
4. **Confidential files**: they can only move through `move_to_confidential`, which pauses the run and shows an approval card in the UI (one card for the whole batch). If you refuse, they stay at the root.
5. **Preferences (memory)**: the agent first loads saved preferences (`memory_search` with an empty query, since search is literal and accent-sensitive). When there is more than one reasonable way to organize and no saved preference covers it, it asks at most 2 multiple-choice questions as a card in the UI. Each answer is saved with `memory_remember`; later runs apply it without asking, and still-ambiguous files get a sensible default. Only rules are saved, never file names, contents or personal data.
6. **Guarantee**: while the agent makes progress, it is asked again for files left at the root; then non-confidential leftovers go to `Outros/`.

Agent tools (`file-tools.mjs`): `list_directory`, `read_file`, `create_subdirectory`, `remove_empty_subdirectory`, `move_file`, `move_files` (many moves in one call, to keep cost low on big folders) and `move_to_confidential` (needs approval). Every path is confined to the selected folder; absolute paths, `..` and symlinks are refused, and moves never overwrite. `read_file` masks every identifier as `[REDACTED ...]` before the model sees it.

**Local OCR**: images (`.jpg .jpeg .png .webp .bmp .tif .tiff`, up to 15 MiB) and PDFs with little or no text layer (first 3 pages) are read with `tesseract.js` and the Portuguese model bundled in `@tesseract.js-data/por`. Nothing is downloaded or sent out. Big photos are shrunk to 2000 px first; expect about 1 to 3 s per photo, several in parallel. OCR text goes through the same masking, and `read_file` also gives it to the agent, so it can classify screenshots by content. Set `OCR=off` in `.env` to skip it on very large photo folders.

**Local photo analysis** (`vision.mjs`): every photo is also analyzed on this machine with `@huggingface/transformers` (ONNX). `Xenova/detr-resnet-50` counts the people (whole bodies, not only faces), and the count becomes a group: uma pessoa, casal ou dupla, grupo pequeno (3 a 5), grupo grande (6+). Photos without people get a scene from `Xenova/clip-vit-base-patch32`: decoração, comida e bebida, lugar ou paisagem, animal, objeto, captura de tela, documento. The listing shows this next to each photo (e.g. `IMG_4946.jpg | 7M | foto: 2 pessoas (casal ou dupla)`), so the agent can offer to group photos by people and scene in subfolders such as `Fotos/Casal`. The models (about 190 MB) are downloaded once from Hugging Face into `.models/`; after that they load with no network access. Expect about 2 s per photo, one at a time. Set `VISION=off` in `.env` to skip it. Counts can be off for people far away, partly hidden or cut by the frame.

Limits: `.docx` files are not read. OCR misses handwriting, very small or skewed text and low-quality photos, so a document can still slip through.

## Run

```powershell
copy .env.example .env   # then add your ANTHROPIC_API_KEY (or OPENAI_API_KEY + MODEL_ID)
npm install
npm start                # http://localhost:4321
```

The server listens on 127.0.0.1 only. Harness state is kept in `.state/`.

Saved preferences live in `.state/`, in the memory scope `local/file-organizer/preferences` (shared by every run). To start over, set another `MEMORY_SCOPE` in `.env` (for example `local/file-organizer/preferences-2`) and restart.
