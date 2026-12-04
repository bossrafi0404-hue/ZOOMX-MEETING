/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useState } from 'react';
import { AuthModal } from './components/AuthModal';
import { HomeDashboard } from './components/HomeDashboard';
import { MeetingRoom } from './components/MeetingRoom';
import { PreJoinLobby } from './components/PreJoinLobby';
import { AuthProvider } from './context/AuthContext';
import { apiFetch, normalizeMeetingId } from './lib/api';
import { initCapacitorPlugins } from './lib/capacitor';
import type { ActiveSessionState, Meeting } from './types/zoomx';

function ZoomxAppContent() {
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<'login' | 'signup'>('login');
  const [lobbyMeeting, setLobbyMeeting] = useState<Meeting | null>(null);
  const [activeSession, setActiveSession] = useState<ActiveSessionState | null>(null);

  useEffect(() => {
    const lookupJoin = (joinCode: string) => {
      const normalized = normalizeMeetingId(joinCode);
      if (normalized.length >= 6) {
        apiFetch<{ meeting: Meeting }>(`/api/meetings/${normalized}`)
          .then((data) => {
            setLobbyMeeting(data.meeting);
          })
          .catch(() => {
            // Leave on home dashboard where user sees the populated join bar
          });
      }
    };

    void initCapacitorPlugins({ onDeepLinkJoin: lookupJoin });

    const params = new URLSearchParams(window.location.search);
    const joinCode = params.get('join');
    if (joinCode) {
      lookupJoin(joinCode);
    }
  }, []);

  const clearJoinQueryParam = () => {
    const params = new URLSearchParams(window.location.search);
    if (params.has('join')) {
      window.history.replaceState({}, '', window.location.pathname);
    }
  };

  if (activeSession) {
    return (
      <MeetingRoom
        session={activeSession}
        onExit={() => {
          clearJoinQueryParam();
          setActiveSession(null);
          setLobbyMeeting(null);
        }}
      />
    );
  }

  if (lobbyMeeting) {
    return (
      <PreJoinLobby
        meeting={lobbyMeeting}
        onBack={() => {
          clearJoinQueryParam();
          setLobbyMeeting(null);
        }}
        onEnterMeeting={(session) => setActiveSession(session)}
      />
    );
  }

  return (
    <>
      <HomeDashboard
        onOpenAuth={(mode = 'login') => {
          setAuthModalMode(mode);
          setAuthModalOpen(true);
        }}
        onSelectMeetingForLobby={(meeting) => setLobbyMeeting(meeting)}
      />
      <AuthModal
        isOpen={authModalOpen}
        initialMode={authModalMode}
        onClose={() => setAuthModalOpen(false)}
      />
    </>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <ZoomxAppContent />
    </AuthProvider>
  );
}
