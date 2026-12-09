
CREATE INDEX idx_outbox_dead_letters_listener_event
    ON outbox_dead_letters (listener_id, outbox_event_id);
