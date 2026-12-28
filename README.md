# Data Ingestion Studio

**Application** · Source under review

Preview structured records derived from pasted text and model responses.

[Current scope](docs/STATUS.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md)

## Try a small example

Start with [`examples/catalog-export.json`](examples/catalog-export.json).

Compare the proposed fields against the input and review the target adapter before applying anything. See the [public baseline](docs/PRODUCT_BASELINE.md).

## Scope and data

Preview and review the mapping before applying it. Some operations require a target-specific adapter.

Use fictional inputs in a separate workspace. Keep credentials, personal data, exports and backups outside the checkout.

## Check the source

Use Node 24.18 or a compatible later 24.x release and npm. See [package scripts](package.json) for the available checks. Start in a clean checkout at the repository root.

```sh
npm ci --ignore-scripts
npm run build
```

These checks cover selected components. See [validation boundaries](docs/STATUS.md) before using the results to assess a release.

## License

[Source-available evaluation](LICENSE) applies to the original project material. Third-party components retain their own terms.
