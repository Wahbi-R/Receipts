import { useEffect } from 'react'
import { useSplitStore } from './store/useSplitStore'
import { checkUrlForSplit, subscribeToSplit, loadHistory, refreshClaims } from './lib/supabase'
import { startAutosave } from './lib/autosave'
import { initAuth, authReady, whenSignedIn, useAuth } from './lib/auth'
import { initTheme } from './lib/theme'
import { callApi } from './lib/receiptsApi'
import Toast from './components/Toast'
import Header from './components/Header'
import LoadingOverlay from './components/LoadingOverlay'
import UploadScreen from './screens/UploadScreen'
import ItemsScreen from './screens/ItemsScreen'
import PeopleScreen from './screens/PeopleScreen'
import AssignScreen from './screens/AssignScreen'
import SummaryScreen from './screens/SummaryScreen'
import HistoryScreen from './screens/HistoryScreen'
import AccountScreen from './screens/AccountScreen'
import ConnectScreen from './screens/ConnectScreen'

const CONNECT_PAGE = window.location.pathname.startsWith('/connect')

export default function App() {
  const screen = useSplitStore(s => s.screen)
  const splitId = useSplitStore(s => s.splitId)

  const recovering = useAuth(s => s.recovering)

  useEffect(() => {
    // After signing in, this browser's History and "This is me" move to the account.
    whenSignedIn(() => callApi('link_account').then(refreshClaims, err => console.warn('link_account', err)))
    initTheme()
    void initAuth()
    void importLocalHistory()
    // Wait for the saved sign-in, so the split loads as the account and its
    // "This is me" shows as yours rather than someone else's.
    if (!CONNECT_PAGE) void authReady().then(checkUrlForSplit)
    // Signing out: claims made as the account stop being this browser's.
    let signedIn = !!useAuth.getState().session
    return useAuth.subscribe(s => {
      const now = !!s.session
      if (signedIn && !now) void refreshClaims()
      signedIn = now
    })
  }, [])
  useEffect(() => { if (recovering) useSplitStore.getState().setScreen('account') }, [recovering])
  useEffect(() => startAutosave(), [])
  useEffect(() => (splitId ? subscribeToSplit(splitId) : undefined), [splitId])

  return (
    <div className="min-h-screen bg-gray-100 dark:bg-gray-900">
      <LoadingOverlay />
      <Toast />
      <Header />
      <main className="max-w-md mx-auto px-4 py-5">
        {CONNECT_PAGE ? <ConnectScreen /> : <>
        {screen === 'upload'  && <UploadScreen />}
        {screen === 'items'   && <ItemsScreen />}
        {screen === 'people'  && <PeopleScreen />}
        {screen === 'assign'  && <AssignScreen />}
        {screen === 'summary' && <SummaryScreen />}
        {screen === 'history' && <HistoryScreen />}
        {screen === 'account' && <AccountScreen />}
        </>}
      </main>
    </div>
  )
}

/** History used to live only in this browser (localStorage, 5 days). Hand those
 *  split ids to the server once, so they show up in the new History. */
async function importLocalHistory() {
  const FLAG = 'receipts_history_imported'
  try {
    if (localStorage.getItem(FLAG)) return
    const ids = loadHistory().map(e => e.id)
    if (ids.length) await callApi('import', { ids })
    localStorage.setItem(FLAG, '1')
  } catch (err) {
    console.warn('history import', err)
  }
}
