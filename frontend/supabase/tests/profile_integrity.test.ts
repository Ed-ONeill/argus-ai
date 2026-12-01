import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// An isolated in-memory PostgreSQL engine, never a remote Supabase connection.
// auth.uid() and roles model the database side of an authenticated request.
const migration = readFileSync(new URL("../migrations/20261120_profile_integrity.sql", import.meta.url), "utf8");
const schema = readFileSync(new URL("../schema.sql", import.meta.url), "utf8");
const A = "00000000-0000-0000-0000-000000000001";
const B = "00000000-0000-0000-0000-000000000002";
const C = "00000000-0000-0000-0000-000000000003";
const authSchema = `
  create role authenticated nologin;
  create role anon nologin;
  create schema auth;
  create table auth.users (id uuid primary key, raw_user_meta_data jsonb default '{}');
  create function auth.uid() returns uuid language sql stable as
    $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
  grant usage on schema public, auth to authenticated, anon;
  grant execute on function auth.uid() to authenticated, anon;
`;
let db: PGlite;
async function asUser<T>(id: string, sql: string, params: unknown[] = [], role = "authenticated") {
  await db.exec("begin");
  try {
    await db.query("select set_config('request.jwt.claim.sub',$1,true)", [id]);
    await db.exec(`set local role ${role}`);
    return (await db.query<T>(sql, params)).rows;
  } finally { await db.exec("rollback"); }
}
beforeAll(async () => {
  db = new PGlite();
  await db.exec(authSchema + `
    create table public.profiles (
      id uuid primary key references auth.users on delete cascade,
      display_name text, avatar_url text, created_at timestamptz not null default now()
    );
    alter table public.profiles enable row level security;
    create policy "own profile select" on public.profiles for select using(auth.uid()=id);
    create policy "own profile update" on public.profiles for update using(auth.uid()=id);
    grant select, insert, update on public.profiles to authenticated, anon;
    create table public.user_preferences(user_id uuid primary key, value jsonb);
    create table public.research_state(user_id uuid, key text, value jsonb);
    insert into auth.users values
      ('${A}', '{"first_name":" Alice ","last_name":"Smith","display_name":"Metadata name"}'),
      ('${B}', '{"first_name":"Bob"}'), ('${C}', '{}');
    insert into public.profiles values
      ('${A}','Preserved display','existing-avatar','2020-01-01Z'),
      ('${B}',null,null,'2021-01-01Z');
    insert into public.user_preferences values ('${A}','{"sectors":["Energy"]}');
    insert into public.research_state values ('${A}','review:original','{"note":"keep"}');
  `);
}, 30000);
afterAll(async () => { await db?.close(); });

describe.sequential("profile repair against the retained production schema", () => {
  it("reproduces the missing-column and missing-insert-policy failures before repair", async () => {
    await expect(asUser(A, "select first_name,last_name,onboarding_completed from profiles"))
      .rejects.toMatchObject({ code: "42703" });
    await expect(asUser(C, "insert into profiles(id) values($1) returning id", [C]))
      .rejects.toMatchObject({ code: "42501" });
  });

  it("repairs the contract, preserves existing data and does not invent completion", async () => {
    const preferences = await db.query("select * from user_preferences");
    const research = await db.query("select * from research_state");
    await db.exec(migration);
    const [owner] = await asUser<Record<string, unknown>>(A,
      "select id,first_name,last_name,display_name,avatar_url,created_at::text,onboarding_completed from profiles");
    expect(owner).toMatchObject({ id: A, first_name: "Alice", last_name: "Smith",
      display_name: "Preserved display", avatar_url: "existing-avatar", onboarding_completed: false });
    expect(owner.created_at).toContain("2020-01-01");
    expect((await db.query("select * from user_preferences")).rows).toEqual(preferences.rows);
    expect((await db.query("select * from research_state")).rows).toEqual(research.rows);
    expect((await db.query("select count(*)::int n from auth.users")).rows).toEqual([{ n: 3 }]);
  });

  it("allows owner upserts with RETURNING, including defensive creation and completion", async () => {
    expect(await asUser(A, `insert into profiles(id,first_name) values($1,'Edited')
      on conflict(id) do update set first_name=excluded.first_name returning id,first_name`, [A]))
      .toEqual([{ id: A, first_name: "Edited" }]);
    expect(await asUser(C, `insert into profiles(id,onboarding_completed) values($1,true)
      on conflict(id) do update set onboarding_completed=excluded.onboarding_completed returning id,onboarding_completed`, [C]))
      .toEqual([{ id: C, onboarding_completed: true }]);
  });

  it("denies cross-account reads, updates, upserts and owner reassignment", async () => {
    expect(await asUser(B, "select id from profiles where id=$1", [A])).toEqual([]);
    expect(await asUser(B, "update profiles set first_name='Wrong' where id=$1 returning id", [A])).toEqual([]);
    await expect(asUser(B, `insert into profiles(id,first_name) values($1,'Wrong')
      on conflict(id) do update set first_name=excluded.first_name`, [A])).rejects.toMatchObject({ code: "42501" });
    await expect(asUser(B, "update profiles set id=$1 where id=$2", [C,B])).rejects.toMatchObject({ code: "42501" });
  });

  it("denies anonymous reads and writes even when table grants exist", async () => {
    expect(await asUser("", "select * from profiles", [], "anon")).toEqual([]);
    await expect(asUser("", "insert into profiles(id) values($1)", [C], "anon"))
      .rejects.toMatchObject({ code: "42501" });
  });

  it("is repeatable without overwriting names, completion or timestamps", async () => {
    await db.query("update profiles set first_name='User choice',last_name='',onboarding_completed=true where id=$1", [A]);
    const before = (await db.query("select * from profiles order by id")).rows;
    await db.exec(migration);
    expect((await db.query("select * from profiles order by id")).rows).toEqual(before);
    expect((await db.query("select count(*)::int n from pg_policies where tablename='profiles' and cmd='INSERT'")).rows)
      .toEqual([{ n: 1 }]);
  });

  it("keeps signup profile creation and auth deletion cascade working", async () => {
    const id = "00000000-0000-0000-0000-000000000004";
    await db.query("insert into auth.users values($1,$2)", [id, { first_name: " New ", last_name: " User ", display_name: " " }]);
    expect((await db.query("select first_name,last_name,display_name,onboarding_completed from profiles where id=$1", [id])).rows)
      .toEqual([{ first_name: "New", last_name: "User", display_name: "New", onboarding_completed: false }]);
    await db.query("delete from auth.users where id=$1", [id]);
    expect((await db.query("select id from profiles where id=$1", [id])).rows).toEqual([]);
  });
});

it("also applies after the repository's current fresh schema", async () => {
  const fresh = new PGlite();
  try {
    await fresh.exec(authSchema + schema);
    await fresh.exec(migration);
    await fresh.exec(migration);
    await fresh.query("insert into auth.users values($1,$2)", [A, { first_name: "Fresh" }]);
    expect((await fresh.query("select first_name,onboarding_completed from profiles")).rows)
      .toEqual([{ first_name: "Fresh", onboarding_completed: false }]);
  } finally { await fresh.close(); }
}, 30000);
