-- Older receipts retain their measured totals, with no inferred model or split.
ALTER TABLE public.usage_events
    ADD COLUMN model_id varchar(80),
    ADD COLUMN input_tokens bigint,
    ADD COLUMN output_tokens bigint,
    ADD COLUMN cached_input_tokens bigint,
    ADD COLUMN reasoning_tokens bigint,
    ADD CONSTRAINT usage_receipt_details CHECK (
        (model_id IS NULL AND input_tokens IS NULL AND output_tokens IS NULL
            AND cached_input_tokens IS NULL AND reasoning_tokens IS NULL)
        OR (
            kind = 'consumed' AND model_id IS NOT NULL AND model_id ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$'
            AND ((input_tokens IS NULL AND output_tokens IS NULL)
                 OR (input_tokens IS NOT NULL AND output_tokens IS NOT NULL
                     AND input_tokens >= 0 AND output_tokens >= 0
                     AND input_tokens::numeric + output_tokens::numeric = tokens))
            AND (cached_input_tokens IS NULL
                 OR (input_tokens IS NOT NULL AND cached_input_tokens BETWEEN 0 AND input_tokens))
            AND (reasoning_tokens IS NULL
                 OR (output_tokens IS NOT NULL AND reasoning_tokens BETWEEN 0 AND output_tokens))
        )
    );

CREATE INDEX project_usage_event_time ON public.usage_events (consultant_id, project_id, occurred_at);
CREATE INDEX project_agent_task_time ON public.agent_tasks (consultant_id, project_id, created_at);
