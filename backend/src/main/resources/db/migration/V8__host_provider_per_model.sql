-- One automatic HOST provider per installed host chat model (was: one HOST row per user).
DROP INDEX uq_model_providers_host;
CREATE UNIQUE INDEX uq_model_providers_host_model ON model_providers(user_id, model) WHERE kind = 'HOST';
