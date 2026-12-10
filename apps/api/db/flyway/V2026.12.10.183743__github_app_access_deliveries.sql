CREATE TABLE github_app_access_deliveries (
    installation_id BIGINT NOT NULL,
    delivery_id TEXT NOT NULL,
    PRIMARY KEY (installation_id, delivery_id)
);
