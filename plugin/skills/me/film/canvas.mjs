// The drawing package, fetched once into Claude-Mem's own folder by `npx claude-mem me film`.
import { createRequire } from 'node:module';
import { join } from 'node:path';

const tools = createRequire(join(process.env.FILM_TOOLS || process.cwd(), 'package.json'));
export const { createCanvas, loadImage, Path2D, PathOp, GlobalFonts } = tools('@napi-rs/canvas');
export const codecs = () => tools('@napi-rs/webcodecs');
