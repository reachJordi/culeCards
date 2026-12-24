-- Portada de la colección: una foto de la tabla photos (mismo almacenamiento y deduplicado que las cartas).
ALTER TABLE collections ADD COLUMN cover_photo_id INTEGER REFERENCES photos(id) ON DELETE SET NULL;
