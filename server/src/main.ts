// Entry point. node:sqlite prints an ExperimentalWarning on load; filter just that one
// before any module touches the database, then boot the server.
const originalEmit = process.emitWarning;
process.emitWarning = ((warning: string | Error, ...args: unknown[]) => {
  const msg = typeof warning === 'string' ? warning : warning?.message;
  if (msg?.includes('SQLite is an experimental feature')) return;
  return (originalEmit as (...a: unknown[]) => void).call(process, warning, ...args);
}) as typeof process.emitWarning;

await import('./server');

export {};
