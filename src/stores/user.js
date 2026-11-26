import { reactive } from 'vue'
import { ElMessage } from 'element-plus'
import { apiRequest, backendConfig } from '@/utils/backend'
import { hashPassword, verifyPassword } from '@/utils/crypto'

const SESSION_KEY = 'offer_catcher_user'
const ACCOUNTS_KEY = 'offer_catcher_local_accounts'
const DEMO_USER = { id: 'portfolio-demo', username: '体验用户' }
const legacyFields = {
  resumes: 'resumes', journals: 'journals', myNotes: 'my_notes',
  favorites: 'favorites', aiChat: 'ai_chat', profile: 'profile',
  diagnoseHistory: 'diagnose_history', careerTags: 'career_tags',
  likedNotes: 'liked_notes', likedArticles: 'liked_articles'
}
const store = reactive({
  user: null,
  _cache: {},
  _cloudNotes: [],
  _ownedNotes: [],
  get isLoggedIn() { return !!this.user },
  get cloudMode() { return backendConfig.cloud && this.user?.id !== DEMO_USER.id },
  get isCloudUser() { return this.cloudMode && Boolean(this.user) }
})

function read(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback
  } catch {
    return fallback
  }
}

function dataKey(userId) {
  return 'offer_catcher_local_data_' + userId
}

function restoreUser(user) {
  const saved = read(dataKey(user.id), {})
  for (const [field, legacy] of Object.entries(legacyFields)) {
    if (!Object.hasOwn(saved, field)) {
      const value = read('offer_catcher_' + legacy + '_' + user.id, undefined)
      if (value !== undefined) saved[field] = value
    }
  }
  localStorage.setItem(SESSION_KEY, JSON.stringify(user))
  store._cache = saved
  store.user = { ...user, ...saved.profile }
}

let writes = Promise.resolve()
let syncWarning = false

function useCloudAccount({ user, data, notes }) {
  const normalized = { ...data }
  for (const [field, legacy] of Object.entries(legacyFields)) {
    if (!(field in normalized) && legacy in normalized) normalized[field] = normalized[legacy]
  }
  store._ownedNotes = notes || []
  store._cache = normalized
  store.user = user ? { ...normalized.profile, ...user } : null
}

async function authenticateCloud(action, username, password) {
  await writes
  useCloudAccount(await apiRequest(action, { method: 'POST', data: { username, password }, timeout: 25000 }))
  localStorage.removeItem(SESSION_KEY)
  ElMessage.success(action === 'register' ? '云端账户注册成功' : '云端登录成功')
  return true
}

function startDemo() {
  restoreUser(DEMO_USER)
}

async function register(username, password) {
  if (store.cloudMode) return authenticateCloud('register', username, password)
  if (username === DEMO_USER.username) {
    ElMessage.warning('请换一个用户名')
    return false
  }
  const passwordHash = await hashPassword(password)
  const accounts = read(ACCOUNTS_KEY, [])
  const legacy = read('offer_catcher_all_users', {})
  if (accounts.some(account => account.username === username) || Object.hasOwn(legacy, username)) {
    ElMessage.warning('该用户名已被注册')
    return false
  }
  const user = { username, id: crypto.randomUUID(), createdAt: new Date().toISOString() }
  localStorage.setItem(ACCOUNTS_KEY, JSON.stringify([...accounts, { ...user, passwordHash }]))
  restoreUser(user)
  ElMessage.success('注册成功')
  return true
}

async function login(username, password) {
  if (store.cloudMode) return authenticateCloud('login', username, password)
  const accounts = read(ACCOUNTS_KEY, [])
  const account = accounts.find(item => item.username === username)
  const legacyUsers = read('offer_catcher_all_users', {})
  const legacyPasswords = read('offer_catcher_passwords', {})
  const legacy = Object.hasOwn(legacyUsers, username) ? legacyUsers[username] : null
  const passwordHash = account?.passwordHash ||
    (legacy && Object.hasOwn(legacyPasswords, legacy.id) ? legacyPasswords[legacy.id] : null)
  const user = account || legacy
  if (!user?.id || !passwordHash || !(await verifyPassword(password, passwordHash))) {
    ElMessage.warning('用户名或密码不正确')
    return false
  }
  restoreUser({ id: user.id, username, createdAt: user.createdAt })
  ElMessage.success('登录成功')
  return true
}

async function logout() {
  if (store.isCloudUser) {
    await writes
    await apiRequest('logout', { method: 'POST' })
  }
  localStorage.removeItem(SESSION_KEY)
  store.user = null
  store._cache = read(dataKey('guest'), {})
  ElMessage.success('已退出登录')
}

async function initUser() {
  const user = read(SESSION_KEY, null)
  if (backendConfig.cloud) {
    try {
      const session = await apiRequest('session', { timeout: 21000 })
      if (session.user) return useCloudAccount(session)
    } catch (error) {
      ElMessage.warning(error.message)
    }
    if (user?.id === DEMO_USER.id) restoreUser(DEMO_USER)
    return
  }
  if (user?.id && user?.username) restoreUser(user)
  else {
    store._cache = read(dataKey('guest'), {})
    if (!store._cache.resumes) {
      store._cache.resumes = read('offer_catcher_guest_resumes', [])
    }
  }
}

function saveToCache(field, value) {
  const next = { ...store._cache, [field]: value }
  if (store.isCloudUser) {
    const owner = store.user.id
    const data = JSON.parse(JSON.stringify({ field, value }))
    writes = writes.then(async () => {
      if (store.user?.id !== owner) return
      await apiRequest('data', { method: 'PATCH', data })
      syncWarning = false
    }).catch(() => {
      if (!syncWarning) ElMessage.error('云端保存失败，请检查连接后重新保存')
      syncWarning = true
    })
  } else {
    localStorage.setItem(dataKey(store.user?.id || 'guest'), JSON.stringify(next))
  }
  store._cache = next
}

function loadFromCache(field, fallback) {
  return store._cache[field] ?? fallback
}

function saveAIChat(messages) { saveToCache('aiChat', messages) }
function loadAIChat() { return loadFromCache('aiChat', []) }

function saveJournals(journals) { saveToCache('journals', journals) }
function loadJournals() { return loadFromCache('journals', []) }

function saveMyNotes(notes) { saveToCache('myNotes', notes) }
function loadMyNotes() { return store.isCloudUser ? store._ownedNotes : loadFromCache('myNotes', []) }

function saveFavorites(favorites) { saveToCache('favorites', favorites) }
function loadFavorites() { return loadFromCache('favorites', []).filter(item => item && typeof item === 'object') }

function saveResumes(resumes) { saveToCache('resumes', resumes) }
function loadResumes() { return loadFromCache('resumes', []) }

function saveCareerTags(tags) { saveToCache('careerTags', tags) }
function loadCareerTags() { return loadFromCache('careerTags', null) }

function saveProfile(profile) {
  if (!store.user) return
  saveToCache('profile', profile)
  Object.assign(store.user, profile)
}
function loadProfile() { return loadFromCache('profile', {}) }

function saveFavoriteNotes(notes) { saveToCache('favoriteNotes', notes) }
function loadFavoriteNotes() { return loadFromCache('favoriteNotes', loadFromCache('favorites', []).filter(item => typeof item === 'number')) }

function saveLikedNotes(notes) { saveToCache('likedNotes', notes) }
function setCloudLikedNotes(notes) { store._cache.likedNotes = notes }
function loadLikedNotes() { return loadFromCache('likedNotes', []) }

function saveCommunityNotes(notes) {
  localStorage.setItem('offer_catcher_community_notes', JSON.stringify(notes))
}
function loadCommunityNotes() {
  return store.cloudMode ? store._cloudNotes : read('offer_catcher_community_notes', [])
}

async function refreshCommunityNotes() {
  if (store.cloudMode) store._cloudNotes = await apiRequest('community')
}

async function updateCloudNote(operation, id, value) {
  const note = await apiRequest('note', { method: 'POST', data: { operation, id, value } })
  const notes = store._cloudNotes
  const index = notes.findIndex(item => item.id === id)
  if (operation === 'delete') {
    if (index >= 0) notes.splice(index, 1)
  } else if (index >= 0) notes.splice(index, 1, note)
  else notes.unshift(note)
  if (note.author === store.user?.username) {
    const remaining = store._ownedNotes.filter(item => item.id !== id)
    store._ownedNotes = operation === 'delete' ? remaining : [note, ...remaining]
  }
  return note
}

function saveConversationHistory(history) { saveToCache('conversationHistory', history) }
function loadConversationHistory() {
  const legacy = store.user && !store.isCloudUser
    ? read('offer_catcher_conv_hist_' + store.user.id, []) : []
  return loadFromCache('conversationHistory', legacy || [])
}

function saveLikedArticles(articles) { saveToCache('likedArticles', articles) }
function loadLikedArticles() { return loadFromCache('likedArticles', []) }

function saveDiagnoseHistory(history) { saveToCache('diagnoseHistory', history) }
function loadDiagnoseHistory() { return loadFromCache('diagnoseHistory', []) }

Object.assign(store, {
  register, login, startDemo, logout, initUser,
  saveAIChat, loadAIChat,
  saveJournals, loadJournals,
  saveMyNotes, loadMyNotes,
  saveFavorites, loadFavorites,
  saveResumes, loadResumes,
  saveCareerTags, loadCareerTags,
  saveProfile, loadProfile,
  saveLikedNotes, loadLikedNotes, setCloudLikedNotes, saveFavoriteNotes, loadFavoriteNotes,
  saveCommunityNotes, loadCommunityNotes, refreshCommunityNotes, updateCloudNote,
  saveConversationHistory, loadConversationHistory,
  saveDiagnoseHistory, loadDiagnoseHistory,
  saveLikedArticles, loadLikedArticles
})

export function useUserStore() { return store }
