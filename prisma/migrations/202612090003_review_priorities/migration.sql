BEGIN;

-- Priority belongs to a signed-off review revision. Existing revisions have no recorded priority.
ALTER TABLE public.assessment_reviews ADD COLUMN priority text
    CHECK (priority IS NULL OR (priority IN ('high', 'medium', 'low') AND decision <> 'rejected'));

COMMIT;
