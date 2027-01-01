import { Activity, Gavel, Hash, History, FileText, Users } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import toast from 'react-hot-toast';
import aiApi from '../api/ai.api.js';
import groupsApi from '../api/groups.api.js';
import useAuth from '../hooks/useAuth.jsx';
import useMessages from '../hooks/useMessages.jsx';
import useSocket from '../hooks/useSocket.jsx';
import useCatchUp from '../hooks/useCatchUp.js';
import useDecisions from '../hooks/useDecisions.js';
import useDocuments from '../hooks/useDocuments.js';
import AskAIBox from '../components/ai/AskAIBox.jsx';
import CatchUpPanel from '../components/catchUp/CatchUpPanel.jsx';
import MessageList from '../components/chat/MessageList.jsx';
import TypingIndicator from '../components/chat/TypingIndicator.jsx';
import DecisionDialog from '../components/decisions/DecisionDialog.jsx';
import DecisionsPanel from '../components/decisions/DecisionsPanel.jsx';
import DocumentList from '../components/documents/DocumentList.jsx';
import DocumentUpload from '../components/documents/DocumentUpload.jsx';
import AddMemberForm from '../components/groups/AddMemberForm.jsx';
import GroupDetailsPanel from '../components/groups/GroupDetailsPanel.jsx';
import MemberList from '../components/groups/MemberList.jsx';
import Modal from '../components/shared/Modal.jsx';

function GroupChat({ groupId, detailsCollapsed, setDetailsCollapsed }) {
  const navigate = useNavigate();
  const { user: currentUser } = useAuth();
  const { socket, isConnected, aiEnabled } = useSocket();
  const [group, setGroup] = useState(null);
  const [members, setMembers] = useState([]);
  const [typingUsers, setTypingUsers] = useState([]);
  const safetyTimeoutRef = useRef(null);

  const [aiLoading, setAiLoading] = useState(false);
  const [checkingGithub, setCheckingGithub] = useState(false);
  const askedIdRef = useRef(null); // the question this tab is waiting for

  const [isDocumentsModalOpen, setIsDocumentsModalOpen] = useState(false);
  const [loading, setLoading] = useState(true);

  const decisions = useDecisions(groupId);
  const { reload: reloadDecisions } = decisions;
  const [isDecisionsOpen, setIsDecisionsOpen] = useState(false);
  const [markedMessage, setMarkedMessage] = useState(null);
  const catchUp = useCatchUp(groupId);
  const [isCatchUpOpen, setIsCatchUpOpen] = useState(false);
  const closeCatchUp = useCallback(() => setIsCatchUpOpen(false), []);
  // Stable, or the dialogs would take the focus back on every render.
  const closeDecisions = useCallback(() => setIsDecisionsOpen(false), []);
  const closeMarked = useCallback(() => setMarkedMessage(null), []);
  // Only what to show: the server checks the role at every change.
  const canManage = ['owner', 'admin'].includes(members.find((member) => member.user?.id === currentUser?.id)?.role);

  const {
    documents,
    loading: documentsLoading,
    error: documentsError,
    uploadProgressMap,
    ariaAnnouncement,
    uploadDocuments,
    deleteDocument,
    hasMore: hasMoreDocuments,
    loadingMore: loadingMoreDocuments,
    loadMoreDocuments,
    refetchDocuments,
  } = useDocuments(groupId);

  const handleAskAi = async (questionText, clientMessageId) => {
    if (!groupId || !questionText) return false;
    setAiLoading(true);
    askedIdRef.current = clientMessageId;

    try {
      const data = await aiApi.ask({ groupId, question: questionText, clientMessageId });
      if (data?.question) {
        appendMessage(data.question);
      }
      if (data?.message) {
        appendMessage(data.message);
      }
      return true;
    } catch (err) {
      console.error('AI Q&A Error:', err);
      const code = err.response?.data?.error?.code || err.code;
      const status = err.response?.status;
      if (err.response?.data?.code === 'CAPABILITY_DENIED') {
        const errorData = err.response.data;
        appendMessage({
          _id: `denied_${Date.now()}`,
          id: `denied_${Date.now()}`,
          type: 'capability_denied',
          code: 'CAPABILITY_DENIED',
          createdAt: new Date().toISOString(),
          capabilityDeniedData: errorData,
        });
      } else if (code === 'PROMPT_TOO_LARGE' || status === 413) {
        toast.error(
          "The AI request exceeded the model's context limit. If the issue persists, try asking a more specific question or reducing attached document context."
        );
      } else {
        const message = err.response?.data?.message || err.message || 'Failed to process AI question';
        toast.error(message);
      }
      return false;
    } finally {
      askedIdRef.current = null;
      setCheckingGithub(false);
      setAiLoading(false);
    }
  };

  const {
    messages,
    loading: messagesLoading,
    loadingMore,
    error: messagesError,
    hasNextPage,
    loadMore,
    appendMessage,
    updateMessage,
    retry: retryMessages,
  } = useMessages(groupId, catchUp.isReady); // after the read state, because showing the messages moves it

  // Clear typing users on room change or disconnect
  useEffect(() => {
    setTypingUsers([]);
    if (safetyTimeoutRef.current) {
      clearTimeout(safetyTimeoutRef.current);
      safetyTimeoutRef.current = null;
    }
  }, [groupId, isConnected]);

  // Group room join/leave socket lifecycle and real-time message subscription
  useEffect(() => {
    if (!socket || !groupId || !isConnected) return;

    // Again after a lost connection. Once joined, so no change falls between loading and listening.
    socket.emit('group:join', { groupId }, () => reloadDecisions());

    const handleNewMessage = (payload) => {
      if (!payload) return;
      if (payload.groupId && payload.groupId !== groupId) return;
      appendMessage(payload);
    };

    socket.off('new-message', handleNewMessage);
    socket.on('new-message', handleNewMessage);

    return () => {
      socket.off('new-message', handleNewMessage);
      socket.emit('group:leave', { groupId });
    };
  }, [socket, groupId, isConnected, appendMessage, reloadDecisions]);

  // Shown only while a lookup runs. After a lost connection its end could be missed, so it goes then too.
  useEffect(() => {
    if (!socket || !isConnected) return undefined;
    const handleThinking = (payload) => {
      if (!askedIdRef.current || payload?.clientMessageId !== askedIdRef.current) return;
      setCheckingGithub(payload.phase === 'checking_github');
    };
    socket.on('ai:thinking', handleThinking);
    return () => {
      socket.off('ai:thinking', handleThinking);
      setCheckingGithub(false);
    };
  }, [socket, isConnected]);

  // Removed from this group, or the group was archived: leave the page.
  useEffect(() => {
    if (!socket) return undefined;
    const handleRemoved = (payload) => {
      if (payload?.groupId !== groupId) return;
      // Leaving is the person's own action, so only the page changes.
      if (payload.reason !== 'left') toast.error('You no longer have access to this group');
      navigate('/groups', { replace: true });
    };
    socket.on('group:removed', handleRemoved);
    return () => socket.off('group:removed', handleRemoved);
  }, [socket, groupId, navigate]);

  // Ephemeral Real-time User Presence Subscription
  useEffect(() => {
    if (!socket || !isConnected) return;

    const handlePresenceUpdate = (payload) => {
      if (!payload) return;
      const targetUserId = payload.user?.id || payload.user?._id || payload.userId;
      if (!targetUserId) return;

      // Only update members already listed; never append unknown users from presence events.
      setMembers((currentMembers) => {
        return currentMembers.map((m) => {
          const memberUserId = m.user?.id || m.user?._id || m.id || m._id;
          if (memberUserId === targetUserId) {
            const newStatus = payload.status || 'online';
            return {
              ...m,
              status: newStatus,
              user: m.user ? { ...m.user, presence: newStatus } : { id: targetUserId, presence: newStatus },
            };
          }
          return m;
        });
      });
    };

    socket.off('presence:update', handlePresenceUpdate);
    socket.on('presence:update', handlePresenceUpdate);

    return () => {
      socket.off('presence:update', handlePresenceUpdate);
    };
  }, [socket, isConnected]);

  // Ephemeral Real-time Typing Indicator Subscription
  useEffect(() => {
    if (!socket || !isConnected || !groupId) return;

    const handleTyping = (payload) => {
      if (!payload) return;
      if (payload.groupId && payload.groupId !== groupId) return;

      const rawUsers = payload.users || [];
      const currentUserId = currentUser?.id || currentUser?._id;

      const activeTypers = rawUsers.filter(
        (u) => (u.id || u._id) !== currentUserId,
      );

      setTypingUsers(activeTypers);

      if (safetyTimeoutRef.current) {
        clearTimeout(safetyTimeoutRef.current);
      }
      if (activeTypers.length > 0) {
        safetyTimeoutRef.current = setTimeout(() => {
          setTypingUsers([]);
        }, 4000);
      }
    };

    socket.off('typing', handleTyping);
    socket.on('typing', handleTyping);

    return () => {
      socket.off('typing', handleTyping);
      if (safetyTimeoutRef.current) {
        clearTimeout(safetyTimeoutRef.current);
      }
    };
  }, [socket, isConnected, groupId, currentUser]);

  // Real-time Read Receipt Subscription
  useEffect(() => {
    if (!socket || !isConnected || !groupId) return;

    const handleMessageRead = (payload) => {
      if (!payload) return;
      if (payload.groupId && payload.groupId !== groupId) return;

      const { messageId, readBy } = payload;
      if (!messageId || !Array.isArray(readBy)) return;

      const targetMsg = messages.find((m) => m.id === messageId);
      const existingReadBy = targetMsg?.meta?.readBy || [];

      const mergedReadBy = [...existingReadBy];
      readBy.forEach((userObj) => {
        const uId = userObj.id || userObj._id;
        if (uId && !mergedReadBy.some((r) => (r.id || r._id) === uId)) {
          mergedReadBy.push(userObj);
        }
      });

      updateMessage({
        id: messageId,
        meta: {
          ...(targetMsg?.meta || {}),
          readBy: mergedReadBy,
        },
      });
    };

    socket.off('message:read', handleMessageRead);
    socket.on('message:read', handleMessageRead);

    return () => {
      socket.off('message:read', handleMessageRead);
    };
  }, [socket, isConnected, groupId, messages, updateMessage]);

  const fetchGroupDetails = useCallback(async () => {
    if (!groupId) return;
    try {
      setLoading(true);
      const data = await groupsApi.getById(groupId);
      const groupData = data.group || data;
      const membersData = data.members || groupData.members || [];
      setGroup(groupData);
      setMembers(membersData);
    } catch (error) {
      console.error('Failed to fetch group details:', error);
    } finally {
      setLoading(false);
    }
  }, [groupId]);

  useEffect(() => {
    fetchGroupDetails();
  }, [fetchGroupDetails]);

  // Someone may have joined since the page was opened.
  const refreshMembers = useCallback(() => {
    groupsApi.getById(groupId).then((data) => setMembers(data.members || []), () => {}); // the list from before still works
  }, [groupId]);

  const gridColsClass = detailsCollapsed
    ? 'xl:grid-cols-[64px_minmax(0,1fr)_minmax(260px,18%)]'
    : 'xl:grid-cols-[minmax(260px,18%)_minmax(0,1fr)_minmax(260px,18%)]';

  const groupDisplayName = group?.name || groupId?.replace(/-/g, ' ') || 'Group Chat';

  return (
    <div className="h-full overflow-hidden">
      <div className={`grid h-full grid-cols-1 gap-2 overflow-hidden ${gridColsClass}`}>
        {detailsCollapsed ? (
          <aside className="hidden xl:flex min-h-0 w-16 flex-col items-center gap-3 px-1 py-3">
            <button
              type="button"
              onClick={() => setDetailsCollapsed(false)}
              className="flex h-12 w-12 items-center justify-center rounded-sm border-2 border-border bg-background font-black uppercase text-primaryText"
              aria-label="Open sidebar"
            >
              {groupDisplayName.charAt(0)}
            </button>
            <button type="button" className="flex h-12 w-12 items-center justify-center rounded-sm border-2 border-border bg-background text-primaryText">
              <FileText className="h-4 w-4" strokeWidth={2.25} />
            </button>
            <button type="button" className="flex h-12 w-12 items-center justify-center rounded-sm border-2 border-border bg-background text-primaryText">
              <Users className="h-4 w-4" strokeWidth={2.25} />
            </button>
          </aside>
        ) : (
          <aside className="hidden xl:flex min-h-0 min-w-0 flex-col">
            <GroupDetailsPanel
              activeGroupId={groupId}
              group={group}
              onCollapse={() => setDetailsCollapsed(true)}
              loading={loading}
              documents={documents}
              hasMoreDocuments={hasMoreDocuments}
              members={members}
              onOpenDocuments={() => setIsDocumentsModalOpen(true)}
              decisions={decisions}
              onOpenDecisions={() => setIsDecisionsOpen(true)}
              onGithubRepoChange={(githubRepo) => setGroup((current) => ({ ...current, githubRepo }))}
            />
          </aside>
        )}

        <main className="flex min-h-0 min-w-0 flex-col overflow-hidden">
          <section className="dashboard-shell noise-panel accent-purple flex min-h-0 flex-1 flex-col overflow-hidden">
            <div className="flex flex-wrap items-center gap-2 border-b border-border/40 px-3 py-1">
              <div className="flex h-8 w-8 items-center justify-center border-2 border-border bg-groupBlue text-primaryText">
                <Hash className="h-3.5 w-3.5" strokeWidth={2.25} />
              </div>
              <div className="min-w-0 flex-1 basis-48 border-2 border-border bg-[#0f131b] px-3 py-2 shadow-group">
                <p className="truncate text-base font-black uppercase tracking-[0.14em] text-primaryText">
                  {loading ? 'Loading workspace...' : groupDisplayName}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsCatchUpOpen(true)}
                className="flex items-center gap-1.5 border-2 border-border bg-[#0f131b] px-1.5 py-2 text-[10px] font-black uppercase text-primaryText hover:border-groupBlue sm:gap-2 sm:px-2 sm:text-xs sm:tracking-[0.1em]"
              >
                <History className="h-4 w-4" strokeWidth={2.25} aria-hidden="true" />
                What did I miss?{catchUp.readState?.unreadCount > 0 && <span className="bg-groupBlue px-1.5">{catchUp.readState.unreadCount.toLocaleString('en')}<span className="sr-only"> unread when you came in</span></span>}
              </button>
              <button
                type="button"
                onClick={() => setIsDecisionsOpen(true)}
                className="flex items-center gap-1.5 border-2 border-border bg-[#0f131b] px-1.5 py-2 text-[10px] font-black uppercase text-primaryText hover:border-groupBlue sm:gap-2 sm:px-2 sm:text-xs sm:tracking-[0.1em]"
              >
                <Gavel className="h-4 w-4" strokeWidth={2.25} aria-hidden="true" />
                Decisions ({decisions.active.length}{decisions.hasMore.active && '+'})
              </button>
              <div className="hidden items-center gap-2 border-2 border-border bg-[#0f131b] px-2 py-1.5 lg:flex">
                <Activity className="h-4 w-4 text-presenceGreen" strokeWidth={2.25} />
                <span className="text-xs font-black uppercase tracking-[0.18em] text-presenceGreen">
                  {isConnected ? 'Connected' : 'Connecting...'}
                </span>
              </div>
            </div>

            <MessageList
              messages={messages}
              loading={messagesLoading}
              loadingMore={loadingMore}
              error={messagesError}
              hasNextPage={hasNextPage}
              onLoadMore={loadMore}
              onRetry={retryMessages}
              documents={documents}
              activeGroupKey={groupId}
              isDecision={decisions.isDecision}
              onMarkDecision={canManage ? setMarkedMessage : null}
              isOffered={decisions.isOffered}
              onDismissOffer={decisions.dismissOffer}
            />

            {typingUsers.length > 0 && (
              <div className="shrink-0 px-3 pb-1">
                <TypingIndicator users={typingUsers} />
              </div>
            )}

            {aiLoading && (
              <div className="shrink-0 px-3 pb-1">
                <div role="status" className="flex items-center gap-2 rounded-sm border border-aiPurple/50 bg-[#12101b] px-3 py-1.5 text-xs text-aiPurple font-bold">
                  <div className="h-3 w-3 animate-spin rounded-full border-2 border-aiPurple border-t-transparent" />
                  <span>{checkingGithub && aiEnabled !== false ? 'Checking GitHub...' : '🤖 Collix AI is analyzing knowledge base & writing answer...'}</span>
                </div>
              </div>
            )}

            <div className="shrink-0 px-3 pb-2">
              <AskAIBox
                onUploadDocuments={uploadDocuments}
                onOpenDocuments={() => setIsDocumentsModalOpen(true)}
                onAskAi={handleAskAi}
                activeGroupId={groupId}
                members={members}
                onMentionStart={refreshMembers}
              />
            </div>
          </section>
        </main>

        <aside className="hidden xl:flex min-h-0 min-w-0 flex-col">
          <section className="dashboard-shell noise-panel flex min-h-0 flex-1 flex-col px-2 py-3">
            <div className="border-b border-border/40 pb-3">
              <p className="section-label text-aiPurple">
                03 Active Members ({members.length})
              </p>
              <p className="mt-1 text-[10px] font-bold uppercase tracking-[0.18em] text-secondaryText">
                Presence
              </p>
            </div>
            <div className="mt-3 min-h-0 flex-1 pr-2">
              <div className="scroll-panel h-full overflow-y-auto">
                <MemberList members={members} />
              </div>
            </div>
            <div className="mt-2 shrink-0">
              <AddMemberForm groupId={groupId} onMemberAdded={fetchGroupDetails} />
            </div>
          </section>
        </aside>
      </div>

      <div className="sr-only" role="status" aria-live="polite">
        {ariaAnnouncement}
      </div>

      {isCatchUpOpen && <CatchUpPanel groupId={groupId} catchUp={catchUp} aiEnabled={aiEnabled} onClose={closeCatchUp} />}
      {isDecisionsOpen && <DecisionsPanel decisions={decisions} canManage={canManage} onClose={closeDecisions} />}
      {markedMessage && <DecisionDialog groupId={groupId} message={markedMessage} decisions={decisions} onClose={closeMarked} />}

      {isDocumentsModalOpen && (
        <Modal
          isOpen={isDocumentsModalOpen}
          onClose={() => setIsDocumentsModalOpen(false)}
          size="lg"
          sectionLabel="GROUP DOCUMENTS"
          title="Group Documents"
          subtitle="Upload and view team PDF / DOCX files"
        >
          <div className="space-y-4">
            <DocumentUpload groupId={groupId} onUploadDocuments={uploadDocuments} />
            <DocumentList
              documents={documents}
              loading={documentsLoading}
              error={documentsError}
              uploadProgressMap={uploadProgressMap}
              onDeleteDocument={deleteDocument}
              onRetry={refetchDocuments}
              hasMore={hasMoreDocuments}
              loadingMore={loadingMoreDocuments}
              onLoadMore={loadMoreDocuments}
              enableControls
            />
          </div>
        </Modal>
      )}
    </div>
  );
}

// A new page for each group and person: a reply that comes late belongs to the page that asked, not to the group now open.
// Another person can sign in without leaving this page, through a second tab of the same browser.
function GroupChatPage() {
  const { groupId } = useParams();
  const { user } = useAuth();
  const [detailsCollapsed, setDetailsCollapsed] = useState(false);
  return <GroupChat key={`${user?.id} ${groupId}`} groupId={groupId} detailsCollapsed={detailsCollapsed} setDetailsCollapsed={setDetailsCollapsed} />;
}

export default GroupChatPage;
