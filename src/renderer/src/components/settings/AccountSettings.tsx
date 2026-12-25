import { Alert, Avatar, Button, Tag, useConfirm, useToast } from '@renderer/components/ui'
import { useAccountStore } from '@renderer/stores/account'
import { CheckCircle2Icon, CopyIcon, ExternalLinkIcon, LogInIcon, LogOutIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import styles from './AccountSettings.module.css'

export interface AccountSettingsProps {}

export function AccountSettings(_props: AccountSettingsProps) {
  const toast = useToast()
  const confirm = useConfirm()
  const phase = useAccountStore(state => state.phase)
  const profile = useAccountStore(state => state.profile)
  const loginExpiresAt = useAccountStore(state => state.loginExpiresAt)
  const error = useAccountStore(state => state.error)
  const pendingRemoteRevocation = useAccountStore(state => state.pendingRemoteRevocation)
  const pendingRevocationUrl = useAccountStore(state => state.pendingRevocationUrl)
  const accountCenterUrl = useAccountStore(state => state.accountCenterUrl)
  const busy = useAccountStore(state => state.busy)
  const canceling = useAccountStore(state => state.canceling)
  const signedIn = useAccountStore(state => state.signedIn)
  const storeDisplayName = useAccountStore(state => state.displayName)
  const login = useAccountStore(state => state.login)
  const cancelLogin = useAccountStore(state => state.cancelLogin)
  const signOut = useAccountStore(state => state.signOut)
  const dismissRevocationWarning = useAccountStore(state => state.dismissRevocationWarning)
  const openLoginPage = useAccountStore(state => state.openLoginPage)
  const copyLoginUrl = useAccountStore(state => state.copyLoginUrl)
  const openAccountCenter = useAccountStore(state => state.openAccountCenter)
  const openRevocationPage = useAccountStore(state => state.openRevocationPage)
  const clearError = useAccountStore(state => state.clearError)

  const [now, setNow] = useState(() => Date.now())
  const [copied, setCopied] = useState(false)
  const copiedTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const waitingInBrowser = phase === 'awaiting-browser'
  const loginInFlight = waitingInBrowser || phase === 'exchanging'
  const externalRevocation =
    pendingRevocationUrl !== '' && pendingRevocationUrl !== accountCenterUrl

  useEffect(() => {
    if (!waitingInBrowser) {
      return
    }
    setNow(Date.now())
    const ticker = setInterval(() => {
      setNow(Date.now())
    }, 1000)
    return () => clearInterval(ticker)
  }, [waitingInBrowser])

  useEffect(
    () => () => {
      if (copiedTimerRef.current !== undefined) {
        clearTimeout(copiedTimerRef.current)
      }
    },
    []
  )

  const remainingSeconds = loginExpiresAt
    ? Math.max(0, Math.ceil((loginExpiresAt - now) / 1000))
    : 0
  const remainingText = `${Math.floor(remainingSeconds / 60)}:${String(remainingSeconds % 60).padStart(2, '0')}`
  const loginExpired = phase === 'awaiting-browser' && remainingSeconds <= 0

  const displayName = storeDisplayName || '未命名账户'
  // oxlint-disable-next-line typescript/no-misused-spread -- spreading splits by code point, so the initial keeps surrogate pairs whole
  const avatarInitial = [...displayName][0]?.toUpperCase() || 'U'
  const secondaryIdentity = profile?.email || (profile?.username ? `@${profile.username}` : '')
  const loginLoading = phase === 'preparing' || phase === 'restoring'

  async function handleCopyLoginUrl(): Promise<void> {
    const ok = await copyLoginUrl()
    if (!ok) {
      toast.error('复制失败，请重新发起登录')
      return
    }
    setCopied(true)
    if (copiedTimerRef.current !== undefined) {
      clearTimeout(copiedTimerRef.current)
    }
    copiedTimerRef.current = setTimeout(() => {
      setCopied(false)
      copiedTimerRef.current = undefined
    }, 1600)
  }

  function confirmSignOut(): void {
    confirm({
      title: '退出登录？',
      content: '退出后需要重新使用 Akarin ID 登录。',
      okText: '退出登录',
      danger: true,
      cancelText: '取消',
      onOk: () => signOut()
    })
  }

  return (
    <section className={styles.settingsSection} data-settings-section='' aria-label='账户'>
      <h3 className={styles.sectionTitle}>账户</h3>

      {error && (
        <Alert
          className={styles.accountAlert}
          type='error'
          showIcon
          title={error}
          onClose={() => clearError()}
        />
      )}

      {pendingRemoteRevocation && (
        <Alert
          className={styles.accountAlert}
          type='warning'
          showIcon
          title={
            externalRevocation
              ? '旧版或原服务的设备授权尚未撤销，请到原服务控制台手动撤销'
              : '本机已退出，请到鸽云控制台撤销此应用授权'
          }
          action={
            <div className='flex flex-col gap-1'>
              <Button
                size='sm'
                icon={<ExternalLinkIcon className='size-3.5' />}
                onClick={() => void openRevocationPage()}
              >
                {externalRevocation ? '前往原控制台撤销' : '前往控制台撤销'}
              </Button>
              <Button size='sm' variant='ghost' onClick={() => void dismissRevocationWarning()}>
                我知道了
              </Button>
            </div>
          }
        />
      )}

      <div className={styles.settingsBlock}>
        {signedIn ? (
          <div className={`${styles.settingRow} ${styles.settingRowCenter}`}>
            <div className={styles.accountIdentity}>
              <Avatar
                className={styles.identityAvatar}
                size={40}
                src={profile?.picture || undefined}
                alt={displayName}
                fallback={avatarInitial}
              />
              <div className={styles.identityCopy}>
                <div className={styles.identityName}>{displayName}</div>
                {secondaryIdentity && (
                  <div className={styles.identityEmail}>{secondaryIdentity}</div>
                )}
              </div>
            </div>
            <div className={styles.signedInActions}>
              <Button
                icon={<ExternalLinkIcon className='size-3.5' />}
                onClick={() => void openAccountCenter()}
              >
                管理账号
              </Button>
              <Button
                danger
                loading={phase === 'signing-out'}
                disabled={busy}
                icon={<LogOutIcon className='size-4' />}
                onClick={confirmSignOut}
              >
                退出登录
              </Button>
            </div>
          </div>
        ) : loginInFlight ? (
          <>
            <div className={styles.settingRow}>
              <div className={styles.settingCopy}>
                <div className={styles.settingTitleRow}>
                  <span className={styles.settingTitle}>
                    {phase === 'exchanging' ? '正在完成登录' : '等待浏览器完成登录'}
                  </span>
                  {waitingInBrowser && (
                    <Tag tone={loginExpired ? 'error' : 'info'}>
                      {loginExpired ? '已超时' : `剩余 ${remainingText}`}
                    </Tag>
                  )}
                </div>
                <p className={styles.settingDesc}>
                  {phase === 'exchanging'
                    ? '正在向鸽云确认登录状态，请稍候'
                    : loginExpired
                      ? '登录已超时，请取消后重试'
                      : '请在浏览器中使用 Akarin ID 登录并确认授权，完成后将自动返回应用'}
                </p>
              </div>
              <Button loading={canceling} onClick={() => void cancelLogin()}>
                取消登录
              </Button>
            </div>

            {phase === 'awaiting-browser' && (
              <div className={styles.browserActions}>
                <Button
                  size='sm'
                  icon={<ExternalLinkIcon className='size-3.5' />}
                  onClick={() => void openLoginPage()}
                >
                  重新打开浏览器
                </Button>
                <Button
                  size='sm'
                  icon={
                    copied ? (
                      <CheckCircle2Icon className='size-3.5' />
                    ) : (
                      <CopyIcon className='size-3.5' />
                    )
                  }
                  onClick={() => void handleCopyLoginUrl()}
                >
                  {copied ? '已复制' : '复制登录链接'}
                </Button>
              </div>
            )}
          </>
        ) : (
          <div className={`${styles.settingRow} ${styles.settingRowCenter}`}>
            <div className={styles.settingCopy}>
              <div className={styles.settingTitle}>Akarin ID</div>
              <p className={styles.settingDesc}>通过 Akarin ID 登录鸽云账号</p>
            </div>
            <Button
              variant='primary'
              loading={loginLoading}
              disabled={busy || phase === 'restoring'}
              icon={<LogInIcon className='size-4' />}
              onClick={() => void login()}
            >
              使用 Akarin ID 登录
            </Button>
          </div>
        )}
      </div>
    </section>
  )
}

export default AccountSettings
