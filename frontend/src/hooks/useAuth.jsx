import { createContext, useContext, useState, useEffect, useRef } from 'react';
import {
  acceptAuthSession,
  api,
  clearAuthSession,
  getApiModeIdentity,
  getApiRequestIdentity,
  isApiRequestIdentityCurrent,
  reconcilePendingStateIntents,
  switchApiModeAndClearAuth,
} from '../services/api';
import { isTradeSubmissionActive } from '../services/tradeActivity';

const AuthContext = createContext(null);
const ACCEPTED_SESSION_KEY = 'apex_accepted_session';

function identityMarker(identity) {
  return {
    mode: identity.mode,
    authRevision: identity.authRevision,
    authIntent: identity.authIntent,
    sessionId: identity.sessionId,
    userId: identity.userId,
  };
}

function sameAcceptedSession(marker, identity) {
  return Boolean(
    marker && identity?.authenticated &&
    marker.mode?.mode === identity.mode?.mode &&
    marker.mode?.revision === identity.mode?.revision &&
    marker.mode?.nonce === identity.mode?.nonce &&
    marker.authRevision === identity.authRevision &&
    marker.authIntent === identity.authIntent &&
    marker.sessionId === identity.sessionId &&
    marker.userId === identity.userId
  );
}

function readAcceptedSession() {
  try {
    const marker = JSON.parse(sessionStorage.getItem(ACCEPTED_SESSION_KEY) || 'null');
    const identity = getApiRequestIdentity();
    if (!sameAcceptedSession(marker, identity)) return null;
    return {
      userId: identity.userId,
      username: localStorage.getItem('apex_username'),
      identity,
      marker,
    };
  } catch {
    return null;
  }
}

export const AuthProvider = ({ children }) => {
  const [initialSession] = useState(readAcceptedSession);
  const [userId, setUserId] = useState(initialSession?.userId || null);
  const [username, setUsername] = useState(initialSession?.username || null);
  const [userProfile, setUserProfile] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const [stateReady, setStateReady] = useState(false);
  const [apiModeIdentity, setApiModeIdentity] = useState(getApiModeIdentity());
  const [requestIdentity, setRequestIdentity] = useState(initialSession?.identity || null);
  const [sessionNotice, setSessionNotice] = useState(() => {
    if (initialSession) return '';
    try {
      const hadAcceptedSession = Boolean(sessionStorage.getItem(ACCEPTED_SESSION_KEY));
      if (hadAcceptedSession) {
        return 'The account session changed. Sign in again to continue in this tab.';
      }
      if (getApiRequestIdentity().authenticated) {
        return 'An account is active in another tab. Sign in here to explicitly accept an account session.';
      }
    } catch {
      // The login form remains available if per-tab storage is unavailable.
    }
    return '';
  });
  const acceptedIdentityRef = useRef(initialSession?.identity || null);

  useEffect(() => {
    const relevantKeys = [
      'apex_api_mode',
      'apex_api_mode_state',
      'apex_api_mode_intent',
      'apex_auth_session_state',
      'apex_auth_revision',
      'apex_auth_intent',
      'apex_auth_session_id',
      'apex_token',
      'apex_user_id',
      'apex_username',
    ];

    const synchronizeIdentity = () => {
      const current = getApiRequestIdentity();
      setApiModeIdentity(current.mode);

      const accepted = acceptedIdentityRef.current;
      if (accepted && !sameAcceptedSession(accepted, current)) {
        // A receiving tab never adopts a replacement token/account. It becomes
        // unauthenticated and must explicitly sign in in this tab.
        acceptedIdentityRef.current = null;
        sessionStorage.removeItem(ACCEPTED_SESSION_KEY);
        setUserId(null);
        setUsername(null);
        setUserProfile(null);
        setRequestIdentity(null);
        setSessionNotice('The account session changed in another tab. Sign in again to continue.');
      } else if (accepted && current.userId === accepted.userId) {
        acceptedIdentityRef.current = current;
        setRequestIdentity(current);
        sessionStorage.setItem(ACCEPTED_SESSION_KEY, JSON.stringify(identityMarker(current)));
        setUsername(localStorage.getItem('apex_username'));
      }
    };

    const handleStorage = (event) => {
      if (event.storageArea && event.storageArea !== localStorage) return;
      if (event.key !== null && !relevantKeys.includes(event.key)) return;
      synchronizeIdentity();
    };

    const handleModeChange = () => synchronizeIdentity();
    window.addEventListener('storage', handleStorage);
    window.addEventListener('apex-api-mode-changed', handleModeChange);
    synchronizeIdentity();

    let active = true;
    const recoverPersistentState = async () => {
      try {
        await reconcilePendingStateIntents();
        if (active) synchronizeIdentity();
      } catch (error) {
        if (active) {
          acceptedIdentityRef.current = null;
          sessionStorage.removeItem(ACCEPTED_SESSION_KEY);
          setRequestIdentity(null);
          setUserId(null);
          setUsername(null);
          setUserProfile(null);
          setSessionNotice(error?.message || 'Account state could not be safely synchronized. Sign in again.');
        }
      } finally {
        if (active) setStateReady(true);
      }
    };
    recoverPersistentState();

    return () => {
      active = false;
      window.removeEventListener('storage', handleStorage);
      window.removeEventListener('apex-api-mode-changed', handleModeChange);
    };
  }, []);

  const refreshProfile = async (identity = requestIdentity) => {
    if (!identity || !isApiRequestIdentityCurrent(identity, true)) return;
    try {
      const profile = await api.user.getProfile(identity);
      if (!isApiRequestIdentityCurrent(identity, true)) return;
      setUserProfile(profile);
    } catch (err) {
      if (isApiRequestIdentityCurrent(identity, true)) {
        console.error('Failed to load user profile, token might be invalid/expired.', err);
      }
    }
  };

  useEffect(() => {
    if (!stateReady) return undefined;
    let active = true;
    const initializeAuth = async () => {
      setIsLoading(true);
      if (requestIdentity) await refreshProfile(requestIdentity);
      if (active) setIsLoading(false);
    };
    initializeAuth();
    return () => {
      active = false;
    };
  }, [requestIdentity, stateReady]);

  const login = async (email, password) => {
    const identityAtStart = getApiRequestIdentity();
    const res = await api.auth.login(email, password, identityAtStart);
    if (!isApiRequestIdentityCurrent(identityAtStart)) {
      throw {
        status: 409,
        code: 'STALE_CONTEXT',
        message: 'The mode or account session changed during sign-in. Sign in again.',
      };
    }

    const acceptedIdentity = await acceptAuthSession(res, identityAtStart);
    if (!acceptedIdentity) {
      throw {
        status: 409,
        code: 'STALE_CONTEXT',
        message: 'Another authentication or mode change completed first. Sign in again.',
      };
    }
    const marker = identityMarker(acceptedIdentity);
    sessionStorage.setItem(ACCEPTED_SESSION_KEY, JSON.stringify(marker));
    acceptedIdentityRef.current = acceptedIdentity;
    setRequestIdentity(acceptedIdentity);
    setUserId(res.userId);
    setUsername(res.username);
    setUserProfile(null);
    setSessionNotice('');
    return { userId: res.userId, username: res.username };
  };

  const register = async (username, email, password) => {
    const identityAtStart = getApiRequestIdentity();
    const res = await api.auth.register(username, email, password, identityAtStart);
    if (!isApiRequestIdentityCurrent(identityAtStart)) {
      throw {
        status: 409,
        code: 'STALE_CONTEXT',
        message: 'The mode or account session changed during registration. Please try again.',
      };
    }
    return res;
  };

  const resetLocalAuthState = () => {
    acceptedIdentityRef.current = null;
    sessionStorage.removeItem(ACCEPTED_SESSION_KEY);
    setUserId(null);
    setUsername(null);
    setUserProfile(null);
    setRequestIdentity(null);
    setSessionNotice('');
  };

  const logout = async () => {
    try {
      const cleared = await clearAuthSession();
      if (!cleared) {
        setSessionNotice('The session could not be safely cleared. Please try again.');
        return false;
      }
      resetLocalAuthState();
      return true;
    } catch (error) {
      setSessionNotice(error?.message || 'The session could not be safely cleared. Please try again.');
      return false;
    }
  };

  const isAuthenticated = Boolean(requestIdentity?.authenticated);
  const apiMode = apiModeIdentity.mode;

  /**
   * Switch the API environment and clear authentication state.
   *
   * - Commits mode change and logout together under the global activity fence.
   * - Refuses while an order submission is in flight, including other tabs.
   * - Never transfers or merges accounts/balances; the sandbox database and
   *   backend records are left untouched.
   */
  const switchApiMode = async (nextMode) => {
    if (nextMode !== 'LIVE' && nextMode !== 'SANDBOX') return false;
    if (nextMode === getApiModeIdentity().mode) return false;
    if (isTradeSubmissionActive()) return false;

    const changed = await switchApiModeAndClearAuth(nextMode);
    if (!changed) return false;
    setApiModeIdentity(getApiModeIdentity());
    resetLocalAuthState();
    return true;
  };

  // Kept for backwards compatibility; delegates to the guarded switch path.
  const toggleApiMode = () => {
    const nextMode = apiMode === 'LIVE' ? 'SANDBOX' : 'LIVE';
    return switchApiMode(nextMode);
  };

  return (
    <AuthContext.Provider
      value={{
        userId,
        username,
        userProfile,
        isAuthenticated,
        isLoading,
        login,
        register,
        logout,
        refreshProfile,
        apiMode,
        apiModeIdentity,
        requestIdentity,
        sessionNotice,
        switchApiMode,
        toggleApiMode,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined || context === null) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
