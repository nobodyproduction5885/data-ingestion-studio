# Data ingestion baseline

Use the [catalog export](../examples/catalog-export.json) for a disposable preview. Compare each source field, proposed type and target before applying changes. A valid preview establishes shape and mapping only.

Generic apply supports a subset of operations. Target-specific operations require an adapter. Keep an independent export and test that an invalid input produces no writes before using a real collection.
