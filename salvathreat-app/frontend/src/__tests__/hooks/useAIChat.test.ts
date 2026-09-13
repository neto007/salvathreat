import { renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAIChat } from '@/hooks/useAIChat';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  getMessages: vi.fn(),
  // The context-usage bar's data source — resolves to "no data" by default
  // so these tests, which don't care about it, see contextUsage stay null
  // instead of the hook's mount-time fetch throwing on an undefined mock.
  modelInfo: vi.fn().mockResolvedValue({ data: null }),
}));

vi.mock('@/lib/api', () => ({
  API_BASE_URL: 'http://localhost:8000',
  aiConversationsApi: {
    list: mocks.list,
    getMessages: mocks.getMessages,
    modelInfo: mocks.modelInfo,
  },
}));

describe('useAIChat — restoring an existing conversation on mount', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('auto-selects the most recently updated conversation and loads its messages', async () => {
    // Ordered by updated_at desc, same as the real /ai-conversations list endpoint.
    mocks.list.mockResolvedValue({
      data: [
        { id: 413, diagram_id: 996, user_id: 1, title: 'Most recent', created_at: 't3' },
        { id: 410, diagram_id: 996, user_id: 1, title: 'Older', created_at: 't1' },
      ],
    });
    mocks.getMessages.mockResolvedValue({
      data: [{ id: 1, conversation_id: 413, role: 'assistant', content: 'hi', created_at: 't3' }],
    });

    const { result } = renderHook(() =>
      useAIChat({ diagramId: 996, activeModelId: null, frameworkId: null }),
    );

    // Simulates reopening the chat panel: this hook instance has never seen
    // this diagram's conversations before, exactly like after a remount.
    await waitFor(() => expect(result.current.activeConvId).toBe(413));
    await waitFor(() => expect(result.current.messages).toHaveLength(1));
    expect(mocks.getMessages).toHaveBeenCalledWith(413);
  });

  it('does not error and leaves no active conversation when the diagram has none yet', async () => {
    mocks.list.mockResolvedValue({ data: [] });

    const { result } = renderHook(() =>
      useAIChat({ diagramId: 996, activeModelId: null, frameworkId: null }),
    );

    await waitFor(() => expect(mocks.list).toHaveBeenCalled());
    expect(result.current.activeConvId).toBeNull();
    expect(mocks.getMessages).not.toHaveBeenCalled();
  });
});

describe('useAIChat — reopening mid-analysis (an unanswered user message)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows a still-streaming state and picks up the reply once it lands, without a manual refresh', async () => {
    mocks.list.mockResolvedValue({
      data: [{ id: 413, diagram_id: 996, user_id: 1, title: 'In progress', created_at: 't1' }],
    });
    // First poll still finds only the user's message (generation still
    // running server-side); the next one finds the assistant's reply.
    mocks.getMessages
      .mockResolvedValueOnce({
        data: [{ id: 1, conversation_id: 413, role: 'user', content: 'analyze this', created_at: 't1' }],
      })
      .mockResolvedValue({
        data: [
          { id: 1, conversation_id: 413, role: 'user', content: 'analyze this', created_at: 't1' },
          { id: 2, conversation_id: 413, role: 'assistant', content: 'done', created_at: 't2' },
        ],
      });

    const { result } = renderHook(() =>
      useAIChat({ diagramId: 996, activeModelId: null, frameworkId: null }),
    );

    await waitFor(() => expect(result.current.messages).toHaveLength(1));
    // Reopening mid-analysis shows the same "thinking" state a live stream
    // would — not a blank input box that looks like nothing is happening.
    expect(result.current.isStreaming).toBe(true);

    // The poll interval is 4s — this waits out one or more real poll ticks
    // until the mocked reply lands, rather than asserting on a fixed number
    // of ticks (which is what makes mixing fake timers with async mocks
    // flaky in the first place).
    await waitFor(() => expect(result.current.messages).toHaveLength(2), { timeout: 10000 });
    expect(result.current.isStreaming).toBe(false);
  }, 15000);
});

describe('useAIChat — context-usage bar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('combines the last turn\'s token usage with the model\'s context window', async () => {
    mocks.modelInfo.mockResolvedValue({
      data: { context_window: 32768, max_output_tokens: 8192 },
    });
    mocks.list.mockResolvedValue({
      data: [{ id: 413, diagram_id: 996, user_id: 1, title: 'x', created_at: 't1' }],
    });
    mocks.getMessages.mockResolvedValue({
      data: [
        { id: 1, conversation_id: 413, role: 'user', content: 'hi', created_at: 't1' },
        {
          id: 2, conversation_id: 413, role: 'assistant', content: 'hello',
          created_at: 't2', input_tokens: 20000, output_tokens: 1000,
        },
      ],
    });

    const { result } = renderHook(() =>
      useAIChat({ diagramId: 996, activeModelId: null, frameworkId: null }),
    );

    await waitFor(() => expect(result.current.messages).toHaveLength(2));
    await waitFor(() => expect(result.current.contextUsage).not.toBeNull());
    expect(result.current.contextUsage).toEqual({ used: 21000, max: 32768 });
  });

  it('uses the MOST RECENT assistant turn\'s usage, not an earlier one in the same conversation', async () => {
    mocks.modelInfo.mockResolvedValue({
      data: { context_window: 32768, max_output_tokens: 8192 },
    });
    mocks.list.mockResolvedValue({
      data: [{ id: 413, diagram_id: 996, user_id: 1, title: 'x', created_at: 't1' }],
    });
    mocks.getMessages.mockResolvedValue({
      data: [
        {
          id: 1, conversation_id: 413, role: 'assistant', content: 'first reply',
          created_at: 't1', input_tokens: 5000, output_tokens: 500,
        },
        {
          id: 2, conversation_id: 413, role: 'assistant', content: 'second reply',
          created_at: 't2', input_tokens: 30000, output_tokens: 2000,
        },
      ],
    });

    const { result } = renderHook(() =>
      useAIChat({ diagramId: 996, activeModelId: null, frameworkId: null }),
    );

    await waitFor(() => expect(result.current.contextUsage).not.toBeNull());
    expect(result.current.contextUsage).toEqual({ used: 32000, max: 32768 });
  });

  it('stays null when the provider could not be reached to measure the context window', async () => {
    mocks.modelInfo.mockResolvedValue({ data: null });
    mocks.list.mockResolvedValue({
      data: [{ id: 413, diagram_id: 996, user_id: 1, title: 'x', created_at: 't1' }],
    });
    mocks.getMessages.mockResolvedValue({
      data: [
        {
          id: 1, conversation_id: 413, role: 'assistant', content: 'hello',
          created_at: 't1', input_tokens: 5000, output_tokens: 500,
        },
      ],
    });

    const { result } = renderHook(() =>
      useAIChat({ diagramId: 996, activeModelId: null, frameworkId: null }),
    );

    await waitFor(() => expect(result.current.messages).toHaveLength(1));
    expect(result.current.contextUsage).toBeNull();
  });

  it('stays null before any turn has reported token usage', async () => {
    mocks.modelInfo.mockResolvedValue({
      data: { context_window: 32768, max_output_tokens: 8192 },
    });
    mocks.list.mockResolvedValue({ data: [] });

    const { result } = renderHook(() =>
      useAIChat({ diagramId: 996, activeModelId: null, frameworkId: null }),
    );

    await waitFor(() => expect(mocks.modelInfo).toHaveBeenCalled());
    expect(result.current.contextUsage).toBeNull();
  });
});
