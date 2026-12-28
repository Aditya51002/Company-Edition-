import { createContext, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import useAuth from '../hooks/useAuth.jsx';
import { connectSocket, disconnectSocket } from '../socket/socketClient.js';
import { revocationAction, revocationMessage } from '../utils/session.js';

// How long another tab gets to save the new token after a password change.
const NEW_TOKEN_WAIT_MS = 5000;

export const SocketContext = createContext(null);

export function SocketProvider({ children }) {
  const { token, isAuthenticated, adoptSession, endSession } = useAuth();
  const [socket, setSocket] = useState(null);
  const [isConnected, setIsConnected] = useState(false);
  const [connectionError, setConnectionError] = useState(null);
  const [aiEnabled, setAiEnabled] = useState(null); // the company's setting, null until the server says it

  useEffect(() => {
    if (!isAuthenticated || !token) {
      disconnectSocket();
      setSocket(null);
      setIsConnected(false);
      setConnectionError(null);
      setAiEnabled(null);
      return;
    }

    const socketInstance = connectSocket(token);
    setSocket(socketInstance);

    if (socketInstance) {
      setIsConnected(socketInstance.connected);

      const onConnect = () => {
        setIsConnected(true);
        setConnectionError(null);
      };

      const onDisconnect = (reason) => {
        setIsConnected(false);
        if (reason === 'io server disconnect') {
          setConnectionError('Server disconnected the connection');
        }
      };

      const onConnectError = (error) => {
        setIsConnected(false);
        setConnectionError(error?.message || 'Failed to authenticate socket connection');
      };

      const onAiSetting = ({ enabled }) => setAiEnabled(enabled);

      // The server has already refused this token. Signing out is local only: calling the
      // logout route here would end the new session made by another tab.
      let waitTimer;
      const onSessionRevoked = ({ reason } = {}, waited = false) => {
        const storedToken = localStorage.getItem('collix_token');
        const action = revocationAction({ reason, socketToken: token, storedToken });
        if (action === 'adopt') {
          // A refused token is handled by the request interceptor; a network failure must not sign out every tab.
          adoptSession(storedToken).catch((error) => console.error('Could not resume the session:', error.message));
        } else if (action === 'wait' && !waited) {
          waitTimer = setTimeout(() => onSessionRevoked({ reason }, true), NEW_TOKEN_WAIT_MS);
        } else if (action !== 'ignore') {
          toast.error(revocationMessage(reason));
          endSession();
        }
      };

      // Off before on to guarantee no duplicate listeners
      socketInstance.off('connect', onConnect);
      socketInstance.off('disconnect', onDisconnect);
      socketInstance.off('connect_error', onConnectError);
      socketInstance.off('session:revoked', onSessionRevoked);
      socketInstance.off('ai:setting', onAiSetting);

      socketInstance.on('connect', onConnect);
      socketInstance.on('disconnect', onDisconnect);
      socketInstance.on('connect_error', onConnectError);
      socketInstance.on('session:revoked', onSessionRevoked);
      socketInstance.on('ai:setting', onAiSetting);

      return () => {
        socketInstance.off('connect', onConnect);
        socketInstance.off('disconnect', onDisconnect);
        socketInstance.off('connect_error', onConnectError);
        socketInstance.off('session:revoked', onSessionRevoked);
        socketInstance.off('ai:setting', onAiSetting);
        clearTimeout(waitTimer);
      };
    }
  }, [token, isAuthenticated, adoptSession, endSession]);

  const value = useMemo(
    () => ({
      socket,
      isConnected,
      connectionError,
      aiEnabled,
    }),
    [socket, isConnected, connectionError, aiEnabled],
  );

  return <SocketContext.Provider value={value}>{children}</SocketContext.Provider>;
}
