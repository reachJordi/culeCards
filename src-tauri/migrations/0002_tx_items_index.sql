-- Índice para el coste y el destino de cada ejemplar (ficha de carta y Economía).
CREATE INDEX IF NOT EXISTS idx_tx_items_copy_dir ON transaction_items(copy_id, direction);
