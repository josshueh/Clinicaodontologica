-- OdontoCloud: additional anamnesis field for clinical history.
alter table public.clinical_histories
  add column if not exists habits text;
