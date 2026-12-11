-- OdontoCloud: distinguish adult and pediatric clinical records.
alter table public.clinical_histories
  add column if not exists history_type text not null default 'adult';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'clinical_histories_history_type_check'
      and conrelid = 'public.clinical_histories'::regclass
  ) then
    alter table public.clinical_histories
      add constraint clinical_histories_history_type_check
      check (history_type in ('adult', 'child'));
  end if;
end $$;
