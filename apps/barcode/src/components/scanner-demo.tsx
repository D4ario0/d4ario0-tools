import { Reader, Scanner } from '@d4ario0/barcode/browser';
import { code128Reader, ean13Reader, ean8Reader, qrReader } from '@d4ario0/barcode/lazy';
import { buttonVariants } from 'fumadocs-ui/components/ui/button';
import { useEffect, useRef, useState } from 'react';

// A UPC-A code is read as EAN-13 with a leading zero.
const readers = [qrReader, code128Reader, ean13Reader, ean8Reader];
const frame = { region: 'center', maxSide: 640 } as const;

const names: Partial<Record<Scanner.Format, string>> = {
  qr_code: 'QR code',
  code_128: 'Code 128',
  ean_13: 'EAN-13',
  ean_8: 'EAN-8',
};

/** The browser's detector if it reads every format, else our readers. Or ours in any case. */
async function pickDetector(ours: boolean) {
  const native = ours ? undefined : await Scanner.nativeDetector(readers.map((reader) => reader.format), { verify: true });
  if (native?.ok) return native.map((detector) => ({ detector, engine: "the browser's BarcodeDetector" }));
  const own = await Scanner.readerDetector(readers, frame);
  return own.map((detector) => ({ detector, engine: 'our WebAssembly readers' }));
}

export function ScannerDemo() {
  const video = useRef<HTMLVideoElement>(null);
  const scanner = useRef<Reader.Reader>(undefined);
  /** Counts starts and stops, so that a start that was stopped meanwhile does not open the camera. */
  const turn = useRef(0);
  const [status, setStatus] = useState<Reader.Status>('idle');
  const [flash, setFlash] = useState<Reader.Flash>({ available: false, on: false });
  const [scans, setScans] = useState<readonly Reader.Scan[]>([]);
  const [message, setMessage] = useState('');
  const [engine, setEngine] = useState('');
  const [ours, setOurs] = useState(false);

  const stop = () => {
    turn.current++;
    scanner.current?.dispose();
    scanner.current = undefined;
    setStatus('idle');
    setFlash({ available: false, on: false });
  };

  const start = async () => {
    const mine = ++turn.current;
    setMessage('');
    setStatus('starting');
    const picked = await pickDetector(ours);
    if (mine !== turn.current || !video.current) return;
    if (!picked.ok) {
      setStatus('error');
      setMessage(picked.error.message);
      return;
    }
    setEngine(picked.value.engine);
    const reader = Reader.create(video.current, {
      detector: picked.value.detector,
      maxScansPerSecond: 10,
      // A code that stays in view is reported again after a moment: list it once, on top.
      onScan: (scan) => setScans((last) => [scan, ...last.filter((old) => old.value !== scan.value || old.format !== scan.format)].slice(0, 5)),
    });
    scanner.current = reader;
    reader.status.subscribe((next) => next !== 'idle' && setStatus(next));
    reader.flash.subscribe(setFlash);
    reader.error.subscribe((error) => setMessage(error?.message ?? ''));
    await reader.start();
  };

  // Leaving the page closes the camera.
  useEffect(() => () => {
    turn.current++;
    scanner.current?.dispose();
  }, []);

  const on = status === 'starting' || status === 'running' || status === 'paused';

  return (
    <div className="not-prose my-6 flex flex-col gap-4">
      <div className="relative aspect-video overflow-hidden rounded-xl border bg-black">
        <video ref={video} muted playsInline className="size-full object-cover" />
        {status === 'running' && (
          <div aria-hidden="true" className="absolute top-1/2 left-1/2 aspect-square h-2/3 -translate-x-1/2 -translate-y-1/2 rounded-xl border-2 border-white/80" />
        )}
        {status !== 'running' && (
          <p className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-white/80">
            {status === 'starting' ? 'Opening the camera…' : status === 'paused' ? 'Paused' : message || 'The camera is off'}
          </p>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={on ? stop : () => void start()} className={buttonVariants({ variant: 'primary', size: 'sm' })}>
          {on ? 'Stop' : 'Start camera'}
        </button>
        {flash.available && (
          <button type="button" aria-pressed={flash.on} onClick={() => void scanner.current?.toggleFlash()} className={buttonVariants({ variant: 'secondary', size: 'sm' })}>
            {flash.on ? 'Torch off' : 'Torch on'}
          </button>
        )}
        <label className="flex items-center gap-2 text-sm text-fd-muted-foreground">
          <input type="checkbox" checked={ours} disabled={on} onChange={(event) => setOurs(event.target.checked)} />
          Always use our readers
        </label>
      </div>

      <div className="rounded-xl border p-4 text-sm">
        <p className="text-fd-muted-foreground">{status === 'running' ? `Reading with ${engine}.` : 'What you scan is listed here.'}</p>
        <ol aria-live="polite" className="flex flex-col gap-1">
          {scans.map((scan) => (
            <li key={`${scan.format} ${scan.value}`} className="mt-2 flex gap-3">
              <span className="w-20 shrink-0 text-fd-muted-foreground">{names[scan.format] ?? scan.format}</span>
              <span className="min-w-0 break-words font-mono">{scan.value}</span>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
