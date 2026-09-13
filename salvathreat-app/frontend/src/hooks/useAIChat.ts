/**
 * AI Chat hook — manages conversation state and SSE streaming.
 *
 * Uses raw fetch() for the streaming endpoint because axios does not support
 * Server-Sent Events. The Bearer token is read directly from localStorage,
 * matching the pattern used by AuthContext.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { API_BASE_URL, aiConversationsApi } from '@/lib/api';
import { toast } from 'sonner';

export interface DiagramProposalNode {
  id: string;
  type: 'custom';
  position: { x: number; y: number };
  data: { label: string; type: 'process' | 'datastore' | 'external' | 'boundary' };
  zIndex: number;
  width?: number;
  height?: number;
}

export interface DiagramProposalEdge {
  id: string;
  source: string;
  target: string;
  sourceHandle: string;
  targetHandle: string;
  animated: boolean;
  label: string;
  type: 'custom';
  data: Record<string, unknown>;
}

export interface Proposal {
  id: string;
  type: 'threat' | 'mitigation' | 'remove_threat' | 'remove_mitigation' | 'create_model' | 'suggest_kb_threat' | 'suggest_kb_mitigation' | 'update_risk' | 'create_diagram';
  element_id: string;
  element_type: string;
  element_label?: string;
  threat_id?: number;
  mitigation_id?: number;
  diagram_item_id?: number;
  diagram_threat_id?: number;
  name: string;
  description: string;
  category?: string;
  model_id?: number;
  pending_model_proposal_id?: string;
  framework_id?: number;
  framework_name?: string;
  reasoning?: string;
  confidence?: 'low' | 'medium' | 'high';
  for_threat_proposal_id?: string;
  likelihood?: number;
  impact?: number;
  risk_score?: number;
  severity?: 'low' | 'medium' | 'high' | 'critical';
  diagram_nodes?: DiagramProposalNode[];
  diagram_edges?: DiagramProposalEdge[];
  status: 'pending' | 'approved' | 'dismissed';
}

export interface ImageAttachment {
  data: string;
  mimeType: string;
}

export interface ChatMessage {
  id: number;
  conversation_id: number;
  role: 'user' | 'assistant';
  content: string;
  proposals?: Proposal[];
  image_attachments?: ImageAttachment[] | null;
  created_at: string;
  // This turn's total prompt+completion tokens — what the context-usage bar
  // is built from. Only ever set on assistant messages.
  input_tokens?: number | null;
  output_tokens?: number | null;
}

export interface Conversation {
  id: number;
  diagram_id: number;
  user_id: number;
  title: string | null;
  created_at: string;
}

interface UseAIChatOptions {
  diagramId: number | null;
  activeModelId: number | null;
  frameworkId: number | null;
  onModelCreated?: (modelId: number, model: { id: number; name: string; framework_id: number; framework_name: string }) => void;
  onProposalApproved?: () => void;
  /** Called with the exact nodes/edges just written to `diagram_data` when a `create_diagram` proposal is approved, so the canvas can append them without a full reload. */
  onDiagramCreated?: (nodes: DiagramProposalNode[], edges: DiagramProposalEdge[]) => void;
}

export function useAIChat({ diagramId, activeModelId, frameworkId, onModelCreated, onProposalApproved, onDiagramCreated }: UseAIChatOptions) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeConvId, setActiveConvId] = useState<number | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [streamingContent, setStreamingContent] = useState('');
  const [thinkingStep, setThinkingStep] = useState('');
  const [thinkingHistory, setThinkingHistory] = useState<string[]>([]);
  // 1-based place in the backend's generation queue while waiting for a free
  // model slot (see backend `ai/generation-gate.ts`); null once running.
  const [queuePosition, setQueuePosition] = useState<number | null>(null);
  const [isStreaming, setIsStreaming] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  // Tracks a model created mid-conversation so subsequent messages use the right model_id
  const [createdModelId, setCreatedModelId] = useState<number | null>(null);
  const [createdFrameworkId, setCreatedFrameworkId] = useState<number | null>(null);
  // The active model's real context window (fetched once — it rarely
  // changes) — the context-usage bar's denominator. `null` while loading or
  // when the provider couldn't be reached to measure it.
  const [contextWindow, setContextWindow] = useState<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    let cancelled = false;
    aiConversationsApi.modelInfo()
      .then((res) => {
        if (!cancelled) setContextWindow(res.data?.context_window ?? null);
      })
      .catch(() => {
        if (!cancelled) setContextWindow(null);
      });
    return () => { cancelled = true; };
  }, []);

  const effectiveModelId = createdModelId ?? activeModelId;
  const effectiveFrameworkId = createdFrameworkId ?? frameworkId;

  const stopWatchingForReply = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  // The actual generation runs server-side independently of this component's
  // lifetime (see streamChat in ai-service.ts) — it keeps running and does
  // eventually persist its reply even if the tab navigated away mid-stream.
  // But a fresh mount (closing/reopening the panel, or leaving the page and
  // coming back) has no live SSE connection to reattach to, so a
  // conversation left with a trailing unanswered user message would
  // otherwise render as a plain idle input box, indistinguishable from one
  // that's just waiting for the user to type — this polls the persisted
  // message list until the reply lands, showing the normal "thinking"
  // UI in the meantime instead. Gives up after ~30 minutes (this app's
  // local-model provider has been observed taking that long on a large
  // context) rather than polling forever if the generation genuinely died
  // without ever writing a reply.
  const watchForReply = useCallback((convId: number, knownMessageCount: number) => {
    stopWatchingForReply();
    setIsStreaming(true);
    let attempts = 0;
    const MAX_ATTEMPTS = 450; // ~30 min at 4s
    pollRef.current = setInterval(async () => {
      attempts += 1;
      if (attempts > MAX_ATTEMPTS) {
        stopWatchingForReply();
        setIsStreaming(false);
        return;
      }
      try {
        const res = await aiConversationsApi.getMessages(convId);
        const latest: ChatMessage[] = res.data;
        const last = latest[latest.length - 1];
        if (latest.length > knownMessageCount && last?.role === 'assistant') {
          stopWatchingForReply();
          setMessages(latest);
          setIsStreaming(false);
          loadConversations();
        }
      } catch {
        // transient — keep trying until MAX_ATTEMPTS
      }
    }, 4000);
  }, [stopWatchingForReply]);

  useEffect(() => stopWatchingForReply, [stopWatchingForReply]);

  // When user manually switches the model selector, clear any AI-created override
  // so the user's explicit selection always takes precedence.
  useEffect(() => {
    setCreatedModelId(null);
    setCreatedFrameworkId(null);
  }, [activeModelId]);

  // Load conversations when diagram changes, and restore the most recently
  // active one (conversations are returned ordered by `updated_at desc`) so
  // that closing/reopening the chat panel — which remounts this hook and
  // resets its local state — doesn't look like the conversation was lost.
  // Reset first so a diagramId change never bleeds a stale activeConvId/
  // messages from the previous diagram into the new one while this loads.
  useEffect(() => {
    if (!diagramId) return;
    setActiveConvId(null);
    setMessages([]);
    stopWatchingForReply();
    loadConversations().then((convs) => {
      if (convs.length > 0) {
        setActiveConvId(convs[0].id);
        loadMessages(convs[0].id).then((msgs) => {
          if (!msgs) return;
          const last = msgs[msgs.length - 1];
          if (last?.role === 'user') watchForReply(convs[0].id, msgs.length);
        });
      }
    });
  }, [diagramId]);

  const loadConversations = useCallback(async (): Promise<Conversation[]> => {
    if (!diagramId) return [];
    try {
      const res = await aiConversationsApi.list({ diagram_id: diagramId });
      setConversations(res.data);
      return res.data;
    } catch {
      // silently ignore
      return [];
    }
  }, [diagramId]);

  const loadMessages = useCallback(async (convId: number): Promise<ChatMessage[] | undefined> => {
    try {
      setIsLoading(true);
      const res = await aiConversationsApi.getMessages(convId);
      setMessages(res.data);
      return res.data;
    } catch {
      toast.error('Failed to load conversation');
      return undefined;
    } finally {
      setIsLoading(false);
    }
  }, []);

  const createConversation = useCallback(async (): Promise<number | null> => {
    if (!diagramId) return null;
    try {
      const res = await aiConversationsApi.create({ diagram_id: diagramId });
      const conv: Conversation = res.data;
      setConversations((prev) => [conv, ...prev]);
      setActiveConvId(conv.id);
      setMessages([]);
      return conv.id;
    } catch {
      toast.error('Failed to start conversation');
      return null;
    }
  }, [diagramId]);

  const selectConversation = useCallback(async (convId: number) => {
    stopWatchingForReply();
    setActiveConvId(convId);
    const msgs = await loadMessages(convId);
    if (!msgs) return;
    const last = msgs[msgs.length - 1];
    if (last?.role === 'user') watchForReply(convId, msgs.length);
  }, [loadMessages, stopWatchingForReply, watchForReply]);

  const sendMessage = useCallback(async (content: string, images: ImageAttachment[] = []) => {
    if (!content.trim() || isStreaming) return;

    let convId = activeConvId;
    if (!convId) {
      convId = await createConversation();
      if (!convId) return;
    }

    const token = localStorage.getItem('token');

    // Optimistically add user message
    const tempUserMsg: ChatMessage = {
      id: Date.now(),
      conversation_id: convId,
      role: 'user',
      content,
      image_attachments: images.length ? images : null,
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, tempUserMsg]);
    setIsStreaming(true);
    setStreamingContent('');
    setThinkingHistory([]);

    abortRef.current = new AbortController();

    const params = new URLSearchParams();
    if (effectiveModelId) params.append('active_model_id', String(effectiveModelId));
    if (effectiveFrameworkId) params.append('framework_id', String(effectiveFrameworkId));

    try {
      const response = await fetch(
        `${API_BASE_URL}/api/ai-conversations/${convId}/messages?${params}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify(images.length ? { content, images } : { content }),
          signal: abortRef.current.signal,
        }
      );

      if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.detail || `HTTP ${response.status}`);
      }

      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let accumulatedText = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          if (!line.startsWith('data: ')) continue;
          try {
            const data = JSON.parse(line.slice(6));
            if (typeof data.queued === 'number') {
              setQueuePosition(data.queued);
            } else if (data.thinking) {
              setQueuePosition(null);
              setThinkingStep(data.thinking);
              setThinkingHistory(prev => {
                const last = prev[prev.length - 1];
                return last === data.thinking ? prev : [...prev, data.thinking];
              });
            } else if (data.delta) {
              setQueuePosition(null);
              setThinkingStep('');
              accumulatedText += data.delta;
              setStreamingContent(accumulatedText);
            } else if (data.done && data.message) {
              setStreamingContent('');
              // Replace temp user msg + add real assistant message
              setMessages((prev) => {
                const filtered = prev.filter((m) => m.id !== tempUserMsg.id);
                return [
                  ...filtered,
                  { ...tempUserMsg, id: (data.message.id - 1) || tempUserMsg.id },
                  {
                    id: data.message.id,
                    conversation_id: convId!,
                    role: 'assistant' as const,
                    content: data.message.content,
                    proposals: data.message.proposals,
                    created_at: data.message.created_at,
                  },
                ];
              });
              // Refresh conversations list to update title
              await loadConversations();
            } else if (data.error) {
              throw new Error(data.error);
            }
          } catch (parseErr) {
            // ignore malformed SSE lines
          }
        }
      }
    } catch (err: any) {
      if (err.name === 'AbortError') return;
      setStreamingContent('');
      setMessages((prev) => prev.filter((m) => m.id !== tempUserMsg.id));
      toast.error(err.message || 'AI request failed');
    } finally {
      setIsStreaming(false);
      setStreamingContent('');
      setThinkingStep('');
      setQueuePosition(null);
    }
  }, [activeConvId, isStreaming, effectiveModelId, effectiveFrameworkId, createConversation, loadConversations]);

  const approveProposal = useCallback(async (
    messageId: number, proposalId: string
  ) => {
    if (!activeConvId) return;
    try {
      const res = await aiConversationsApi.approveProposal(activeConvId, messageId, proposalId);
      const result = res.data as any;

      const _MODEL_BEARING = new Set(['threat', 'mitigation', 'suggest_kb_threat', 'suggest_kb_mitigation']);
      setMessages((prev) =>
        prev.map((m) => {
          if (m.id !== messageId) return m;
          let updatedProposals = m.proposals?.map((p) =>
            p.id === proposalId ? { ...p, status: 'approved' as const } : p
          );
          // When a model is created, patch sibling proposals with the new model_id.
          // Use pending_model_proposal_id for explicit multi-framework linking;
          // fall back to the old model_id=falsy heuristic for backward compat.
          if (result?.type === 'create_model' && result?.id) {
            updatedProposals = updatedProposals?.map((p) => {
              if (!_MODEL_BEARING.has(p.type)) return p;
              if (p.pending_model_proposal_id === proposalId) {
                return { ...p, model_id: result.id };
              }
              if (!p.model_id && !p.pending_model_proposal_id) {
                return { ...p, model_id: result.id };
              }
              return p;
            });
          }
          return { ...m, proposals: updatedProposals };
        })
      );

      if (result?.type === 'create_model') {
        setCreatedModelId(result.id);
        setCreatedFrameworkId(result.framework_id);
        onModelCreated?.(result.id, {
          id: result.id,
          name: result.name,
          framework_id: result.framework_id,
          framework_name: result.framework_name,
        });
        toast.success(`Threat model "${result.name}" created`);
      } else if (result?.type === 'update_risk') {
        const sev = result.severity ? ` — ${result.severity.toUpperCase()}` : '';
        toast.success(`Risk scores saved (${result.likelihood ?? '?'}×${result.impact ?? '?'} = ${result.risk_score ?? '?'}${sev})`);
      } else if (result?.type === 'remove_threat') {
        toast.success('Threat removed from diagram');
      } else if (result?.type === 'remove_mitigation') {
        toast.success('Mitigation removed from diagram');
      } else if (result?.type === 'suggest_kb_threat') {
        toast.success('Custom threat added to knowledge base and diagram');
      } else if (result?.type === 'suggest_kb_mitigation') {
        toast.success('Custom mitigation added to knowledge base and diagram');
      } else if (result?.type === 'threat') {
        toast.success('Threat added to diagram');
      } else if (result?.type === 'mitigation') {
        toast.success('Mitigation added to diagram');
      } else if (result?.type === 'create_diagram') {
        toast.success(`${result.node_count} element${result.node_count === 1 ? '' : 's'} added to diagram`);
        const approvedProposal = messages
          .find((m) => m.id === messageId)
          ?.proposals?.find((p) => p.id === proposalId);
        if (approvedProposal?.diagram_nodes && approvedProposal?.diagram_edges) {
          onDiagramCreated?.(approvedProposal.diagram_nodes, approvedProposal.diagram_edges);
        }
      } else {
        toast.success('Approved');
      }
      // Notify diagram canvas to refresh T&M badges
      onProposalApproved?.();
    } catch (err: any) {
      toast.error(err.response?.data?.detail || 'Failed to approve proposal');
    }
  }, [activeConvId, onModelCreated, onProposalApproved, onDiagramCreated, messages]);

  const dismissProposal = useCallback(async (
    messageId: number, proposalId: string
  ) => {
    if (!activeConvId) return;
    try {
      await aiConversationsApi.dismissProposal(activeConvId, messageId, proposalId);
      setMessages((prev) =>
        prev.map((m) =>
          m.id !== messageId ? m : {
            ...m,
            proposals: m.proposals?.map((p) =>
              p.id === proposalId ? { ...p, status: 'dismissed' as const } : p
            ),
          }
        )
      );
    } catch {
      toast.error('Failed to dismiss proposal');
    }
  }, [activeConvId]);

  const stopStreaming = useCallback(() => {
    abortRef.current?.abort();
    // Also covers the "watching for a reply to an in-flight generation
    // started before this mount" case — there's no live connection to abort
    // there, so this just stops waiting rather than cancelling the backend job.
    stopWatchingForReply();
    setIsStreaming(false);
  }, [stopWatchingForReply]);

  const deleteConversation = useCallback(async (convId: number) => {
    try {
      await aiConversationsApi.delete(convId);
      setConversations((prev) => prev.filter((c) => c.id !== convId));
      if (activeConvId === convId) {
        setActiveConvId(null);
        setMessages([]);
        setCreatedModelId(null);
        setCreatedFrameworkId(null);
      }
      toast.success('Conversation deleted');
    } catch {
      toast.error('Failed to delete conversation');
    }
  }, [activeConvId]);

  const approveAll = useCallback(async () => {
    if (!activeConvId) return;
    try {
      const res = await aiConversationsApi.approveAll(activeConvId);
      const { created_threats, created_mitigations, created_models } = res.data as any;

      setMessages((prev) =>
        prev.map((m) => ({
          ...m,
          proposals: m.proposals?.map((p) =>
            p.status === 'pending' && p.type !== 'remove_threat' && p.type !== 'remove_mitigation'
              ? { ...p, status: 'approved' as const }
              : p
          ),
        }))
      );

      if (created_models?.length > 0) {
        const latest = created_models[created_models.length - 1];
        setCreatedModelId(latest.id);
        setCreatedFrameworkId(latest.framework_id);
        onModelCreated?.(latest.id, latest);
      }

      const parts: string[] = [];
      if (created_models?.length) parts.push(`${created_models.length} model${created_models.length !== 1 ? 's' : ''} created`);
      if (created_threats > 0) parts.push(`${created_threats} threat${created_threats !== 1 ? 's' : ''} added`);
      if (created_mitigations > 0) parts.push(`${created_mitigations} mitigation${created_mitigations !== 1 ? 's' : ''} added`);
      toast.success(parts.length ? `All approved — ${parts.join(', ')}` : 'All proposals approved');
      onProposalApproved?.();
    } catch (err: any) {
      toast.error(err.response?.data?.detail || 'Failed to approve all proposals');
    }
  }, [activeConvId, onModelCreated, onProposalApproved]);

  // Pending model-creation proposals (shown separately — must be approved before threats)
  const pendingModelCount = messages.reduce(
    (sum, m) => sum + (m.proposals?.filter(
      (p) => p.status === 'pending' && p.type === 'create_model'
    ).length ?? 0),
    0
  );

  // Pending add-proposals (removals and model creation excluded — those need individual approval)
  const pendingCount = messages.reduce(
    (sum, m) => sum + (m.proposals?.filter(
      (p) => p.status === 'pending' && p.type !== 'remove_threat' && p.type !== 'remove_mitigation'
    ).length ?? 0),
    0
  );

  const pendingRemovalCount = messages.reduce(
    (sum, m) => sum + (m.proposals?.filter(
      (p) => p.status === 'pending' && (p.type === 'remove_threat' || p.type === 'remove_mitigation')
    ).length ?? 0),
    0
  );

  // The most recent turn's total tokens against the model's real context
  // window — this is what the NEXT message in this conversation has to fit
  // alongside (system prompt + tools + full history are all resent every
  // turn), so it's the actual, actionable number, not an estimate.
  const lastTokenUsage = [...messages].reverse().find(
    (m) => m.role === 'assistant' && (m.input_tokens || m.output_tokens)
  );
  const contextUsage = (contextWindow && lastTokenUsage)
    ? {
        used: (lastTokenUsage.input_tokens ?? 0) + (lastTokenUsage.output_tokens ?? 0),
        max: contextWindow,
      }
    : null;

  return {
    conversations,
    activeConvId,
    messages,
    streamingContent,
    thinkingStep,
    thinkingHistory,
    queuePosition,
    isStreaming,
    isLoading,
    pendingCount,
    pendingRemovalCount,
    pendingModelCount,
    effectiveModelId,
    contextUsage,
    sendMessage,
    selectConversation,
    createConversation,
    deleteConversation,
    approveProposal,
    dismissProposal,
    approveAll,
    stopStreaming,
  };
}
