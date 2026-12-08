// Local photo analysis: how many people are in a photo and, for photos without
// people, what the scene is. Runs on this machine with transformers.js (ONNX):
// photos are never sent anywhere. The models are downloaded once into .models/.
//   people: Xenova/detr-resnet-50 (object detection, "person" boxes)
//   scene:  Xenova/clip-vit-base-patch32 (zero-shot labels), only when nobody is
//           in the photo: CLIP is unreliable at telling one person from a couple.
import { join, dirname } from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// VISION=off in .env turns it off (for example on a huge photo folder).
export const VISION_ENABLED = !/^(off|0|false|no)$/i.test(process.env.VISION || '');
const PERSON_SCORE = 0.7;
const MIN_PERSON_AREA = 0.004;   // ignore tiny people far in the background (0.4% of the photo)
const MAX_SIDE = 1200;           // shrink before analysis: much faster, same counts
const TIMEOUT = 90000;

const SCENES = [
  ['decoração', 'a photo of decoration, flowers, a table setting or ornaments'],
  ['comida e bebida', 'a photo of a cake, food or drinks'],
  ['lugar ou paisagem', 'a photo of a building, a room, a venue or a landscape'],
  ['animal', 'a photo of an animal or a pet'],
  ['objeto', 'a photo of an object or a product'],
  ['captura de tela', 'a screenshot of a phone or computer screen'],
  ['documento', 'a photo or scan of a document, receipt or printed text'],
];

export function peopleGroup(n) {
  if (n === 0) return 'sem pessoas';
  if (n === 1) return 'uma pessoa';
  if (n === 2) return 'casal ou dupla';
  if (n <= 5) return 'grupo pequeno (3 a 5)';
  return 'grupo grande (6+)';
}

let models;
async function loadModels() {
  models ??= (async () => {
    const T = await import('@huggingface/transformers');
    const dir = join(here, '.models');
    T.env.cacheDir = dir;
    // Once both models are in .models/, load them from there with no network at all;
    // otherwise download them once from Hugging Face into that folder.
    const local = ['Xenova/detr-resnet-50', 'Xenova/clip-vit-base-patch32']
      .every(m => existsSync(join(dir, m, 'onnx', 'model_quantized.onnx')));
    T.env.localModelPath = dir;
    T.env.allowLocalModels = local;
    T.env.allowRemoteModels = !local;
    const detect = await T.pipeline('object-detection', 'Xenova/detr-resnet-50', { dtype: 'q8' });
    const scene = await T.pipeline('zero-shot-image-classification', 'Xenova/clip-vit-base-patch32', { dtype: 'q8' });
    return { T, detect, scene };
  })();
  try { return await models; } catch (e) { models = undefined; throw e; }
}
export const visionLoaded = () => !!models;

// One photo at a time: ONNX already uses every core, parallel calls only fight.
let queue = Promise.resolve();
export function analyzeImage(path) {
  const run = queue.then(() => analyze(path));
  queue = run.catch(() => {});
  return run;
}

async function analyze(path) {
  const { T, detect, scene } = await loadModels();
  let timer;
  const work = (async () => {
    let image = await T.RawImage.read(path);
    const longest = Math.max(image.width, image.height);
    if (longest > MAX_SIDE) {
      const k = MAX_SIDE / longest;
      image = await image.resize(Math.round(image.width * k), Math.round(image.height * k));
    }
    const area = image.width * image.height;
    const boxes = await detect(image, { threshold: PERSON_SCORE });
    const people = boxes.filter(b => b.label === 'person' &&
      ((b.box.xmax - b.box.xmin) * (b.box.ymax - b.box.ymin)) / area >= MIN_PERSON_AREA).length;
    const result = { people, group: peopleGroup(people) };
    if (people === 0) {
      const scores = await scene(image, SCENES.map(s => s[1]));
      const best = scores[0];
      const name = SCENES.find(s => s[1] === best.label)?.[0];
      result.scene = best.score >= 0.3 ? name : 'outros';
    }
    return result;
  })();
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Photo analysis timeout')), TIMEOUT); });
  try { return await Promise.race([work, timeout]); } finally { clearTimeout(timer); }
}

// Short text for the agent's listing, e.g. "foto: 2 pessoas (casal ou dupla)".
export function describeVision(v) {
  if (!v) return '';
  if (v.people > 0) return `foto: ${v.people} pessoa${v.people === 1 ? '' : 's'} (${v.group})`;
  return `foto sem pessoas: ${v.scene}`;
}
