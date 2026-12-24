// Rough speed check for the QR encoder and reader. Run before and after changing src/_internal/qr or pkgs/_wasm-helpers/qr:
//   node test/support/bench-qr.ts
// Numbers depend on the machine; compare two runs on the same one.
import { Qr, qrReader } from "@d4ario0/barcode/qr";
import { svg } from "@d4ario0/barcode/renderer";

const time = (name: string, run: () => void, iterations = 2000) => {
  for (let i = 0; i < 200; i++) run(); // warm up
  const start = performance.now();
  for (let i = 0; i < iterations; i++) run();
  console.log(name.padEnd(14), ((performance.now() - start) / iterations).toFixed(3), "ms");
};

time("encode url", () => Qr.make("https://example.com/a?b=c"));
time("encode 1000", () => Qr.make("x".repeat(1000)));
time("encode v40", () => Qr.make("y".repeat(2900), { recovery: "L" }), 300);
const qr = Qr.make("https://example.com").getOrThrow();
time("svg", () => qr.render(svg()));
time("svg round", () => qr.render(svg({ dots: "round", corners: { shape: "round" } })));

// One 1280x720 white frame with a code drawn at 8 px per module.
const code = Qr.make("https://example.com/decode-bench").getOrThrow().modules;
const [width, height, scale] = [1280, 720, 8] as const;
const data = new Uint8ClampedArray(width * height * 4).fill(255);
code.forEach((row, y) => row.forEach((dark, x) => {
  if (!dark) return;
  for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
    const i = ((300 + y * scale + dy) * width + 500 + x * scale + dx) * 4;
    data[i] = data[i + 1] = data[i + 2] = 0;
  }
}));
const reader = (await qrReader()).getOrThrow();
time("read 720p", () => reader.read({ width, height, data }).getOrThrow(), 200);
const blank = new Uint8ClampedArray(data.length).fill(255);
time("blank 720p", () => reader.scan({ width, height, data: blank }), 200);
