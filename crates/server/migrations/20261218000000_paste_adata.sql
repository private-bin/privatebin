ALTER TABLE pastes ADD COLUMN adata TEXT NULL;

UPDATE pastes SET adata = json_extract(CAST(data AS TEXT), '$.adata');
