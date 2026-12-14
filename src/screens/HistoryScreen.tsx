import { useEffect, useMemo, useState } from 'react'
import { useSplitStore } from '../store/useSplitStore'
import { loadHistory, openSplit } from '../lib/supabase'
import { callApi, type HistorySplit } from '../lib/receiptsApi'
import { splitStatus, sumDebts, type Debt, type SplitStatus } from '../lib/balances'
import { formatMoney, receiptCurrency } from '../lib/money'
import { useAuth } from '../lib/auth'

type Filter = 'all' | 'open' | 'settled'

/** Totals per currency, e.g. "$42.10 + ¥3,000". */
function totalsLine(debts: Debt[]): string {
  const per = new Map<string, number>()
  debts.forEach(d => per.set(d.currency, (per.get(d.currency) ?? 0) + d.amount))
  return [...per].map(([c, a]) => formatMoney(a, c)).join(' + ')
}

function DebtCard({ title, tone, debts }: { title: string; tone: 'in' | 'out'; debts: Debt[] }) {
  const colour = tone === 'in' ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400'
  return (
    <div className="flex-1 min-w-0 rounded-2xl bg-white dark:bg-gray-800 shadow-sm px-4 py-3">
      <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">{title}</p>
      <p className={`text-xl font-bold tracking-tight mt-0.5 ${colour}`}>{debts.length ? totalsLine(debts) : '—'}</p>
      <div className="mt-2 flex flex-col gap-1">
        {debts.slice(0, 6).map(d => (
          <div key={`${d.name}|${d.currency}`} className="flex items-center text-xs">
            <span className="w-2 h-2 rounded-full mr-1.5 shrink-0" style={{ backgroundColor: d.color }} />
            <span className="flex-1 truncate">{d.name}</span>
            <span className="font-semibold tabular-nums">{formatMoney(d.amount, d.currency)}</span>
          </div>
        ))}
        {debts.length > 6 && <p className="text-[11px] text-gray-400">+{debts.length - 6} more</p>}
      </div>
    </div>
  )
}

function StatusLine({ status }: { status: SplitStatus }) {
  switch (status.kind) {
    case 'unclaimed': return <span className="text-violet-500">Tap in and pick "This is me"</span>
    case 'no-payer':  return <span className="text-amber-600 dark:text-amber-400">Who paid? not set</span>
    case 'settled':   return <span className="text-emerald-600 dark:text-emerald-400">✓ Settled</span>
    case 'open': {
      const parts = [
        ...status.owedToYou.map(d => `${d.name} owes you ${formatMoney(d.amount, d.currency)}`),
        ...status.youOwe.map(d => `you owe ${d.name} ${formatMoney(d.amount, d.currency)}`),
      ]
      return <span className={status.youOwe.length ? 'text-rose-600 dark:text-rose-400' : 'text-emerald-600 dark:text-emerald-400'}>
        {parts.length > 2 ? `${parts.slice(0, 2).join(' · ')} · +${parts.length - 2}` : parts.join(' · ')}
      </span>
    }
  }
}

export default function HistoryScreen() {
  const setScreen = useSplitStore(s => s.setScreen)
  const signedIn = useAuth(s => !!s.session)
  const [splits, setSplits] = useState<HistorySplit[] | null>(null)
  const [error, setError] = useState(false)
  const [filter, setFilter] = useState<Filter>('all')

  useEffect(() => {
    callApi<{ splits: HistorySplit[] }>('history')
      .then(r => setSplits(r.splits))
      .catch(() => setError(true))
  }, [signedIn])

  const rows = useMemo(() => (splits ?? []).map(s => ({ split: s, status: splitStatus(s) })), [splits])
  const owedToYou = sumDebts(rows.flatMap(r => r.status.kind === 'open' ? r.status.owedToYou : []))
  const youOwe = sumDebts(rows.flatMap(r => r.status.kind === 'open' ? r.status.youOwe : []))
  const shown = rows.filter(r => filter === 'all' || (filter === 'open') === (r.status.kind !== 'settled'))

  const hide = async (id: string) => {
    setSplits(s => s?.filter(x => x.id !== id) ?? null)
    await callApi('hide', { id }).catch(() => {})
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold tracking-tight">Your splits</h1>
        <button onClick={() => setScreen('upload')}
          className="text-sm text-emerald-500 font-semibold hover:text-emerald-600 transition-colors">← Back</button>
      </div>

      {error ? (
        <OfflineList />
      ) : splits === null ? (
        <div className="rounded-2xl bg-white dark:bg-gray-800 shadow-sm px-4 py-8 text-center text-gray-400 text-sm">Loading…</div>
      ) : (
        <>
          <div className="flex gap-3">
            <DebtCard title="You're owed" tone="in" debts={owedToYou} />
            <DebtCard title="You owe" tone="out" debts={youOwe} />
          </div>

          {!signedIn && (
            <button onClick={() => setScreen('account')}
              className="rounded-2xl border border-dashed border-gray-300 dark:border-gray-600 px-4 py-2.5 text-left text-xs text-gray-500 hover:border-emerald-500 transition-colors">
              Saved on this browser only. <span className="font-semibold text-emerald-600">Sign in or link a device</span> to see it everywhere.
            </button>
          )}

          <div className="flex gap-1.5">
            {(['all', 'open', 'settled'] as Filter[]).map(f => (
              <button key={f} onClick={() => setFilter(f)}
                className={`px-3 py-1 rounded-full text-xs font-semibold capitalize transition-colors ${
                  filter === f ? 'bg-emerald-500 text-white' : 'bg-white dark:bg-gray-800 text-gray-500 shadow-sm'}`}>
                {f} <span className="opacity-70">{f === 'all' ? rows.length : rows.filter(r => (f === 'open') === (r.status.kind !== 'settled')).length}</span>
              </button>
            ))}
          </div>

          {shown.length === 0 ? (
            <div className="rounded-2xl bg-white dark:bg-gray-800 shadow-sm px-4 py-8 text-center text-gray-400 text-sm">
              {rows.length ? 'Nothing here' : 'No splits yet. Ones you make or open will show up here.'}
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {shown.map(({ split: s, status }) => (
                <div key={s.id} className="group relative">
                  <button onClick={() => openSplit(s.id)}
                    className="w-full rounded-2xl bg-white dark:bg-gray-800 shadow-sm px-4 py-3 text-left hover:ring-2 hover:ring-emerald-500 transition-all active:scale-[.98]">
                    <div className="flex items-baseline justify-between gap-2 pr-5">
                      <span className="font-semibold text-sm truncate">{s.receipt.title || s.people.map(p => p.name).join(', ')}</span>
                      <span className="text-sm font-bold shrink-0">{formatMoney(s.receipt.total, receiptCurrency(s.receipt.currency))}</span>
                    </div>
                    <div className="text-xs text-gray-400 mt-0.5">
                      {new Date(s.created_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}
                      {' · '}{s.people.length} people{s.role === 'creator' ? ' · you made it' : ''}
                    </div>
                    <div className="text-xs font-medium mt-1"><StatusLine status={status} /></div>
                  </button>
                  <button onClick={() => hide(s.id)} title="Hide from your history"
                    className="absolute top-2.5 right-2.5 w-6 h-6 rounded-full text-gray-300 hover:text-gray-600 hover:bg-gray-100 dark:hover:bg-gray-700 text-sm">×</button>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}

/** When the server can't be reached: the splits this browser remembers. */
function OfflineList() {
  const entries = loadHistory()
  return (
    <>
      <p className="text-xs text-gray-500">Couldn't load your history right now. Splits saved on this browser:</p>
      {entries.length === 0 ? (
        <div className="rounded-2xl bg-white dark:bg-gray-800 shadow-sm px-4 py-8 text-center text-gray-400 text-sm">No recent splits found</div>
      ) : entries.map(e => (
        <button key={e.id} onClick={() => openSplit(e.id)}
          className="rounded-2xl bg-white dark:bg-gray-800 shadow-sm px-4 py-3 text-left hover:ring-2 hover:ring-emerald-500 transition-all">
          <div className="flex items-baseline justify-between">
            <span className="font-semibold text-sm">{e.title || e.people.join(', ')}</span>
            <span className="text-sm font-bold">{formatMoney(e.total, e.currency)}</span>
          </div>
          <div className="text-xs text-gray-400 mt-0.5">{new Date(e.created_at).toLocaleDateString()}</div>
        </button>
      ))}
    </>
  )
}
