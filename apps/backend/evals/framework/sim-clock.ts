import type { Pool, PoolConfig } from "pg"

export const SIM_CLOCK_POOL_CONFIG: Partial<PoolConfig> = { options: "-c search_path=public,pg_catalog" }

export class SimClock {
  private current: Date

  private constructor(
    private readonly pool: Pool,
    start: Date
  ) {
    this.current = new Date(start)
  }

  static async install(pool: Pool, start: Date): Promise<SimClock> {
    await pool.query(`
      CREATE TABLE public.eval_clock (
        singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
        t TIMESTAMPTZ NOT NULL
      )
    `)
    await pool.query("INSERT INTO public.eval_clock (t) VALUES ($1)", [start])
    await pool.query(`
      CREATE FUNCTION public.now() RETURNS TIMESTAMPTZ LANGUAGE sql STABLE
      AS $$ SELECT t FROM public.eval_clock $$
    `)
    return new SimClock(pool, start)
  }

  static async attach(pool: Pool, start: Date): Promise<SimClock> {
    const clock = new SimClock(pool, start)
    await pool.query("UPDATE public.eval_clock SET t = $1", [start])
    return clock
  }

  static async resume(pool: Pool): Promise<SimClock> {
    const result = await pool.query<{ t: Date }>("SELECT t FROM public.eval_clock")
    return new SimClock(pool, result.rows[0].t)
  }

  now = (): Date => new Date(this.current)

  async set(next: Date): Promise<void> {
    if (next.getTime() < this.current.getTime()) {
      throw new Error(`SimClock cannot go backwards: ${next.toISOString()} < ${this.current.toISOString()}`)
    }
    await this.pool.query("UPDATE public.eval_clock SET t = $1", [next])
    this.current = new Date(next)
  }
}

export async function assertClockMatches(pool: Pool, source: string, simClock: boolean): Promise<void> {
  const result = await pool.query("SELECT to_regclass('public.eval_clock') IS NOT NULL AS present")
  const present: boolean = result.rows[0].present
  if (present === simClock) return
  throw new Error(
    present
      ? `${source} carries a simulated clock; the suite must opt into simClock to reuse it`
      : `${source} was created without a simulated clock; its column defaults read real time`
  )
}
