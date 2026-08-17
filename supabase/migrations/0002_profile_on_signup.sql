-- Auto-create a profiles row whenever a new auth.users row appears. A DB
-- trigger is more robust than doing this in application code — it fires
-- for every signup path (email/password now, OAuth later) without relying
-- on client code running successfully afterward.
create function public.handle_new_user()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  insert into public.profiles (id, email)
  values (new.id, new.email);
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();
