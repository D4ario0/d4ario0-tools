import { Qr } from '@d4ario0/barcode';

/** A square LED panel showing a QR code, drawn while the site builds. Import it in the page, like `Preview`. */
export function LedPreview({ text, size }: { text: string; size: number }) {
  const { modules } = Qr.make(text, { recovery: 'L' });
  const quiet = 4;
  const side = modules.length + 2 * quiet;
  const scale = Math.floor(size / side);
  if (scale < 1) throw new Error(`LedPreview: ${text} does not fit on ${size} LEDs`);
  const start = Math.floor((size - side * scale) / 2);
  // A dot is a line of length 0 with round ends.
  let lit = '';
  for (let y = 0; y < side * scale; y++) {
    for (let x = 0; x < side * scale; x++) {
      if (!modules[Math.floor(y / scale) - quiet]?.[Math.floor(x / scale) - quiet]) lit += `M${start + x + 0.5} ${start + y + 0.5}h0`;
    }
  }
  return (
    <figure className="not-prose my-4 flex flex-col items-start gap-2">
      <svg viewBox={`0 0 ${size} ${size}`} width={320} height={320} role="img" aria-label={`LED panel with a QR code for ${text}`} className="max-w-full rounded-lg bg-neutral-950 p-2">
        <path d={lit} stroke="#ffb52e" strokeWidth={0.86} strokeLinecap="round" />
      </svg>
      <figcaption className="text-sm text-fd-muted-foreground">{`${size} x ${size} LEDs, ${scale} per module`}</figcaption>
    </figure>
  );
}
