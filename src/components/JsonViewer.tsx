export function JsonViewer({ value, compact = false }: { value: unknown; compact?: boolean }) {
  return <pre className={`json-viewer${compact ? " compact" : ""}`}>{JSON.stringify(value, null, 2)}</pre>;
}
