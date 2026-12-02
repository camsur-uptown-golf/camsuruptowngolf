// Gumagawa ng maliit na malabong preview (blur placeholder) ng 18 aerial na
// larawan ng hero ng bawat butas → src/lib/hole-blurs.ts.
// Patakbuhin ulit kapag pinalitan ang anumang public/golf/aerial-holes/*.webp:
//   node scripts/make-hole-blurs.mjs
import { readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const root = path.resolve(import.meta.dirname, "..");
const dir = path.join(root, "public/golf/aerial-holes");
const files = (await readdir(dir)).filter((f) => /^hole-\d{2}-flyover\.webp$/.test(f)).sort();

const entries = [];
for (const file of files) {
  // 32px ang lapad: ~1 KB bawat isa, sapat para makita ang kulay at hugis.
  const buffer = await sharp(path.join(dir, file)).resize(32).webp({ quality: 40 }).toBuffer();
  entries.push(`  "/golf/aerial-holes/${file}": "data:image/webp;base64,${buffer.toString("base64")}",`);
}

const out = `// GINAWA NG scripts/make-hole-blurs.mjs — huwag i-edit nang mano-mano.
// Malabong preview ng hero ng bawat butas habang naglo-load ang buong larawan.
export const HOLE_BLURS: Record<string, string> = {
${entries.join("\n")}
};
`;
await writeFile(path.join(root, "src/lib/hole-blurs.ts"), out);
console.log(`hole-blurs.ts: ${entries.length} larawan`);
