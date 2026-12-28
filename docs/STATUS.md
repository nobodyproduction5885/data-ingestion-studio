# Data Ingestion Studio · Current scope

Preview structured records derived from pasted text and model responses.

Preview and review the mapping before applying it. Some operations require a target-specific adapter.

## Validation boundaries

Start with the [source instructions](../README.md) and the [example or implementation](../examples/catalog-export.json). Compare the observed result with the expected behavior before relying on it.

Run `python scripts/check-public-source.py` with Python 3.10 or later for an offline link and inventory check. It does not install dependencies, start a service or validate application behavior.

## Roadmap and limits

The status labels below come from source or project notes. A TODO records an idea without a delivery date or commitment.

- **Limited** · Some apply operations need a target-specific adapter. [Source](../src/core/preview.ts)

## Test references

- [`tests/conformance.test.ts`](../tests/conformance.test.ts)
- [`tests/console-evidence.test.ts`](../tests/console-evidence.test.ts)
- [`tests/core-behavior.test.ts`](../tests/core-behavior.test.ts)

## Reporting results

Record the commit, operating system, tool versions, exact command and observed output. Distinguish source checks from interactive use, installation and release qualification. Mark checks that require unavailable inputs as unverified.
