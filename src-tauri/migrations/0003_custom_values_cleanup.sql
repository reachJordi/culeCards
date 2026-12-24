-- Los valores personalizados no tienen clave foránea hacia su entidad (cards o copies según el campo):
-- se borran con ella mediante triggers (también en los borrados en cascada).
CREATE TRIGGER IF NOT EXISTS trg_cards_custom_cleanup AFTER DELETE ON cards BEGIN
  DELETE FROM custom_values
   WHERE entity_id = OLD.id AND field_id IN (SELECT id FROM custom_fields WHERE scope = 'card');
END;
CREATE TRIGGER IF NOT EXISTS trg_copies_custom_cleanup AFTER DELETE ON copies BEGIN
  DELETE FROM custom_values
   WHERE entity_id = OLD.id AND field_id IN (SELECT id FROM custom_fields WHERE scope = 'copy');
END;
