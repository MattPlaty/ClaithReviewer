BEGIN;

ALTER TABLE public.projects ADD COLUMN ready_for_manual_review boolean NOT NULL DEFAULT false;
GRANT UPDATE (ready_for_manual_review) ON public.projects TO cliath_application;

COMMIT;
