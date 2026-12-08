# Roc Kondo: bote ordem nessa baixação

**[English](#english) · [Português](#português)**

A local agent that tidies up your Downloads folder, built on the **OpenWorker Harness SDK**.
Um agente local que arruma sua pasta de downloads, feito com o **OpenWorker Harness SDK**.

> **Where it came from.** This project grew out of what I learned in [**Agent Harness Engineering: Build an agent by wrapping an LLM with a harness**](https://www.deeplearning.ai/courses/agent-harness-engineering), a DeepLearning.AI short course taught by Andrew Ng and Rohit Prasad, who built the open-source OpenWorker Harness SDK together. The course builds a Downloads organizer with tools, guardrails, approvals and memory. Roc Kondo starts from that exercise and adds local OCR, photo analysis, live progress and its own interface.
>
> **De onde veio.** Este projeto nasceu dos aprendizados do curso [**Agent Harness Engineering: Build an agent by wrapping an LLM with a harness**](https://www.deeplearning.ai/courses/agent-harness-engineering), um curso curto da DeepLearning.AI ministrado por Andrew Ng e Rohit Prasad, que criaram juntos o OpenWorker Harness SDK, de código aberto. O curso constrói um organizador de downloads com ferramentas, salvaguardas, aprovações e memória. O Roc Kondo parte desse exercício e acrescenta OCR local, análise de fotos, progresso em tempo real e uma interface própria.
>
> **Andrew Ng** is one of the leading names in AI education. He founded DeepLearning.AI, co-founded Coursera, was a founding lead of Google Brain and chief scientist at Baidu, and is an adjunct professor at Stanford.
>
> **Andrew Ng** é uma das maiores referências em ensino de IA. Fundou a DeepLearning.AI, é cofundador do Coursera, foi um dos fundadores do Google Brain e cientista-chefe do Baidu, e é professor adjunto em Stanford.

<p align="center">
  <img src="docs/screenshots/01-inicio.png" alt="Roc Kondo home screen" width="720">
</p>

---

## English

Local web app: type a folder (default `Downloads/`, relative to your user folder) and click **Botar ordem** ("tidy up"). The interface is in Portuguese.

### How it works

1. **Flatten**: every file in subfolders is moved to the folder root (name clashes become `name (1).ext`). Then the emptied subfolders are removed.
2. **Personal-data scan**: this runs in code, before the agent starts. Text files, PDFs, images and scanned PDFs are checked for CPF, RG, CNH, passport, PIS/NIT, card numbers, bank branch and account, PIX keys and API keys (`sensitive.mjs`, `extract.mjs`). Images and scanned PDFs are read through local OCR. Matching files are marked `CONFIDENCIAL` in the listing.
3. **Organize**: an OpenWorker agent lists and reads the files, creates category subfolders and moves every file into one. The UI lists each tool call live, with a progress bar and status such as "Lendo imagem 5 de 15" ("Reading image 5 of 15").

<p align="center">
  <img src="docs/screenshots/02-lendo-arquivos.png" alt="Live progress while reading files and photos" width="720">
</p>

4. **Preferences (memory)**: the agent first loads saved preferences (`memory_search` with an empty query, because search is literal and accent-sensitive). It may ask questions when:
   - there is more than one reasonable way to organize;
   - no saved preference covers the choice.

   It asks at most 2 multiple-choice questions, as a card in the UI. Each answer is saved with `memory_remember`, and later runs apply it without asking. Files that are still ambiguous get a sensible default. Only rules are saved, never file names, contents or personal data.

<p align="center">
  <img src="docs/screenshots/03-pergunta.png" alt="Preference question card" width="720">
</p>

5. **Confidential files**: these can only move through `move_to_confidential`, which pauses the run and shows one approval card for the whole batch. If you refuse, they stay at the root.

<p align="center">
  <img src="docs/screenshots/04-aprovacao.png" alt="Approval card for files with personal data" width="720">
</p>

6. **Guarantee**: while the agent keeps making progress, it is asked again about files left at the root. After that, non-confidential leftovers go to `Outros/`.

<p align="center">
  <img src="docs/screenshots/05-resultado.png" alt="Agent summary at the end" width="720">
  <br>
  <img src="docs/screenshots/06-atividade.png" alt="Finished run with agent activity and personal-data report" width="720">
</p>

### Agent tools

The tools live in `file-tools.mjs`:

- `list_directory`, `read_file`;
- `create_subdirectory`, `remove_empty_subdirectory`;
- `move_file`, and `move_files`, which makes many moves in one call to keep cost low on big folders;
- `move_to_confidential`, which needs approval.

Every path is confined to the selected folder. Absolute paths, `..` and symlinks are refused, and moves never overwrite. `read_file` masks every identifier as `[REDACTED ...]` before the model sees it.

### Local OCR

- **What is read**:
  - images (`.jpg .jpeg .png .webp .bmp .tif .tiff`) up to 15 MiB;
  - PDFs with little or no text layer: the first 3 pages.
- **How**: `tesseract.js` with the Portuguese model bundled in `@tesseract.js-data/por`. Nothing is downloaded or sent out.
- **Speed**: big photos are shrunk to 2000 px first. Expect about 1 to 3 s per photo, several in parallel.
- **What happens to the text**: it goes through the same masking. `read_file` also gives it to the agent, so screenshots can be classified by content.
- **To turn it off**: set `OCR=off` in `.env`, useful for very large photo folders.

### Local photo analysis

Every photo is also analyzed on this machine (`vision.mjs`) with `@huggingface/transformers` (ONNX).

- `Xenova/detr-resnet-50` counts people: whole bodies, not only faces. The count becomes a group:

  | People | Group |
  |---|---|
  | 1 | one person |
  | 2 | couple or pair |
  | 3 to 5 | small group |
  | 6 or more | large group |

- Photos without people get a scene from `Xenova/clip-vit-base-patch32`: decoration, food and drink, place or landscape, animal, object, screenshot, document.

The listing shows this next to each photo, for example `IMG_4946.jpg | 7M | foto: 2 pessoas (casal ou dupla)`. The agent can then offer to group photos into subfolders such as `Fotos/Casal`.

- **Models**: about 190 MB, downloaded once from Hugging Face into `.models/`. After that they load with no network access.
- **Speed**: about 2 s per photo, one at a time.
- **To turn it off**: set `VISION=off` in `.env`.
- **Accuracy**: counts can be off for people who are far away, partly hidden or cut by the frame.

### Limits

`.docx` files are not read. OCR misses handwriting, very small or skewed text and low-quality photos, so a document with personal data can still slip through.

### Run

```powershell
copy .env.example .env   # then add your ANTHROPIC_API_KEY (or OPENAI_API_KEY + MODEL_ID)
npm install
npm start                # http://localhost:4321
```

- **Network**: the server listens on 127.0.0.1 only.
- **State**: the harness keeps its state in `.state/`.
- **Saved preferences**: these are kept in `.state/`, in the memory scope `local/file-organizer/preferences`, shared by every run.
- **To start over**: set another `MEMORY_SCOPE` in `.env` (for example `local/file-organizer/preferences-2`) and restart.

---

## Português

App web local: digite uma pasta (padrão `Downloads/`, relativa à sua pasta de usuário) e clique em **Botar ordem**.

### Como funciona

1. **Juntar tudo**: todo arquivo das subpastas vai para a raiz da pasta (nomes repetidos viram `nome (1).ext`). Depois as subpastas vazias são removidas.
2. **Busca de dados pessoais**: roda no código, antes de o agente começar. Textos, PDFs, imagens e PDFs digitalizados são verificados atrás de CPF, RG, CNH, passaporte, PIS/NIT, número de cartão, agência e conta, chave PIX e chaves de API (`sensitive.mjs`, `extract.mjs`). Imagens e PDFs digitalizados passam por OCR local. Os arquivos encontrados aparecem como `CONFIDENCIAL` na listagem.
3. **Cada coisa no seu lugar**: um agente OpenWorker lista e lê os arquivos, cria subpastas por categoria e move cada arquivo para uma delas. A interface mostra cada chamada de ferramenta em tempo real, com barra de progresso e status como "Lendo imagem 5 de 15".

<p align="center">
  <img src="docs/screenshots/02-lendo-arquivos.png" alt="Progresso em tempo real lendo arquivos e fotos" width="720">
</p>

4. **Preferências (memória)**: o agente começa carregando as preferências salvas (`memory_search` com busca vazia, porque a busca é literal e sensível a acentos). Ele pode fazer perguntas quando:
   - há mais de um jeito razoável de organizar;
   - nenhuma preferência salva resolve a escolha.

   São no máximo 2 perguntas de múltipla escolha, num cartão na interface. Cada resposta é salva com `memory_remember`, e as próximas arrumações aplicam a regra sem perguntar. Arquivos que continuam ambíguos recebem um padrão sensato. Só regras são salvas, nunca nomes de arquivo, conteúdo ou dados pessoais.

<p align="center">
  <img src="docs/screenshots/03-pergunta.png" alt="Cartão de pergunta de preferência" width="720">
</p>

5. **Arquivos confidenciais**: só podem ser movidos por `move_to_confidential`, que pausa a arrumação e mostra um cartão de aprovação para o lote inteiro. Se você recusar, eles ficam na raiz.

<p align="center">
  <img src="docs/screenshots/04-aprovacao.png" alt="Cartão de aprovação para arquivos com dados pessoais" width="720">
</p>

6. **Garantia**: enquanto o agente avança, ele é cobrado de novo pelos arquivos que ficaram na raiz. Depois disso, o que sobrar sem dados pessoais vai para `Outros/`.

<p align="center">
  <img src="docs/screenshots/05-resultado.png" alt="Resumo do agente no fim" width="720">
  <br>
  <img src="docs/screenshots/06-atividade.png" alt="Arrumação concluída com atividade do agente e relatório de dados pessoais" width="720">
</p>

### Ferramentas do agente

As ferramentas ficam em `file-tools.mjs`:

- `list_directory`, `read_file`;
- `create_subdirectory`, `remove_empty_subdirectory`;
- `move_file`, e `move_files`, que faz vários movimentos numa chamada só para economizar em pastas grandes;
- `move_to_confidential`, que exige aprovação.

Todo caminho fica preso à pasta escolhida. Caminhos absolutos, `..` e links simbólicos são recusados, e nenhum movimento sobrescreve arquivo. `read_file` mascara todo identificador como `[REDACTED ...]` antes de o modelo ver.

### OCR local

- **O que é lido**:
  - imagens (`.jpg .jpeg .png .webp .bmp .tif .tiff`) de até 15 MiB;
  - PDFs com pouca ou nenhuma camada de texto: as 3 primeiras páginas.
- **Como**: `tesseract.js` com o modelo de português que vem em `@tesseract.js-data/por`. Nada é baixado nem enviado para fora.
- **Tempo**: fotos grandes são reduzidas para 2000 px antes. Conte com 1 a 3 s por foto, várias em paralelo.
- **O que acontece com o texto**: passa pelo mesmo mascaramento. `read_file` também entrega o texto ao agente, que consegue classificar capturas de tela pelo conteúdo.
- **Para desligar**: use `OCR=off` no `.env`, útil em pastas de fotos muito grandes.

### Análise local de fotos

Cada foto também é analisada no seu computador (`vision.mjs`) com `@huggingface/transformers` (ONNX).

- `Xenova/detr-resnet-50` conta as pessoas: corpo inteiro, não só rostos. A contagem vira um grupo:

  | Pessoas | Grupo |
  |---|---|
  | 1 | uma pessoa |
  | 2 | casal ou dupla |
  | 3 a 5 | grupo pequeno |
  | 6 ou mais | grupo grande |

- Fotos sem pessoas ganham uma cena pelo `Xenova/clip-vit-base-patch32`: decoração, comida e bebida, lugar ou paisagem, animal, objeto, captura de tela, documento.

A listagem mostra isso ao lado de cada foto, por exemplo `IMG_4946.jpg | 7M | foto: 2 pessoas (casal ou dupla)`. Assim o agente pode sugerir agrupar as fotos em subpastas como `Fotos/Casal`.

- **Modelos**: cerca de 190 MB, baixados uma vez do Hugging Face para `.models/`. Depois disso carregam sem rede.
- **Tempo**: cerca de 2 s por foto, uma de cada vez.
- **Para desligar**: use `VISION=off` no `.env`.
- **Precisão**: a contagem pode errar com pessoas longe, meio escondidas ou cortadas pelo enquadramento.

### Limites

Arquivos `.docx` não são lidos. O OCR erra letra de mão, texto muito pequeno ou torto e fotos de baixa qualidade, então um documento com dados pessoais ainda pode escapar.

### Como rodar

```powershell
copy .env.example .env   # depois coloque sua ANTHROPIC_API_KEY (ou OPENAI_API_KEY + MODEL_ID)
npm install
npm start                # http://localhost:4321
```

- **Rede**: o servidor escuta só em 127.0.0.1.
- **Estado**: o harness guarda o estado em `.state/`.
- **Preferências salvas**: ficam em `.state/`, no escopo de memória `local/file-organizer/preferences`, compartilhado por todas as arrumações.
- **Para recomeçar do zero**: defina outro `MEMORY_SCOPE` no `.env` (por exemplo `local/file-organizer/preferences-2`) e reinicie.

---

## License · Licença

[MIT](LICENSE) © 2026 Roc de Castro
