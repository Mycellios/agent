import { AttachmentFeedback } from "../../components/composer/AttachmentFeedback";
import type { AttachmentNotice } from "../../lib/attachment-selection";
import type { RenderAwaitingReplies } from "../../components/AwaitingReplies";
import { useGeneralPreferences } from "../../lib/general-preferences";
import { isAndroidHost } from "../../lib/android-host";
import { useSpaceRpc, useBoundTaskThreadScope } from "../../lib/space-rpc";
import { useLingui } from "@lingui/react/macro";
import { ATTACHMENT_MAX_COUNT, isAttachmentAudioMimeType, type AgentSkillCatalogEntry, type ApprovalMode, type ThreadMessage } from "@mycellios/contracts";
import type { AgentImportReader, ComposerMention, SlashActionId } from "@mycellios/core";
import {
  clampMentionHighlightIndex,
  mentionChipKey,
  replyAttachment,
  resolveMentionPickerKey,
  SLASH_ACTIONS,
  serializeComposerPrompt,
  truncateSlashDescription,
} from "@mycellios/core";
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@mycellios/ui-web";
import { useIsMobile } from "@mycellios/ui-web/hooks/use-mobile";
import { ArrowUp, AudioLines, Box, File as FileIcon, MessageCircleQuestion, Paperclip, Plus, Puzzle, Settings, Square, Trash2, X } from "lucide-react";
import type { ClipboardEvent, DragEvent, ReactNode, RefObject } from "react";
import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  appendSpeech,
  ComposerVoiceButton,
  ComposerVoiceStrip,
  DraftAudioPreview,
  useComposerVoice,
} from "../../components/composer/ComposerVoice";
import { captureDrop, droppedAgent, mightBeAgent } from "../../lib/agent-drop";
import type { ArtifactTarget } from "../../lib/artifact-open";
import { attachmentPickerAccept } from "../../lib/attachment-picker-accept";
import { useCallSession } from "../../lib/call-session";
import { useComposerIdentity } from "../../lib/chat-attachments";
import type { SendOrigin } from "../../lib/pending-thread-sends";
import { useReviewWorkspace } from "../../lib/review-workspace";
import {
  beginComposerDraftSubmission,
  readComposerContent,
  savedMessageNonce,
  settleComposerDraftSubmission,
  subscribeComposerDraftAccepted,
  subscribeComposerDraftReplaced,
  writeComposerDraft,
  scheduleComposerDraft,
  flushComposerDrafts,
} from "../../lib/composer-draft";
import { isFileDrag, isFilePaste } from "../../lib/pending-attachments";
import { ComposerReplyPreview } from "./chat-context";
import type { PendingAttachment } from "./chat-shared";
import { previewMessageText } from "./chat-shared";
import { ComposerError } from "./composer-error";
import { useNextChatPrompt, type NextPromptRequest } from "./next-chat-prompt";
import {
  ComposerChip,
  ComposerRemoveButton,
  MentionChipIcon,
  MentionOptionIcon,
  slashActionLabel,
} from "./composer-mentions";
import { useComposerLayout } from "./use-composer-layout";
import { QueuePanel } from "./queue-panel";
import { useVoiceShortcut } from "./use-voice-shortcut";
import { ReviewedVoice, useReviewedVoice } from "./reviewed-voice";
import { ComposerApprovals } from "./composer-approvals";

const ATTACHMENT_ACCEPT = attachmentPickerAccept(navigator.userAgent);
export const Composer = memo(function Composer({
  artifactTarget,
  activeName,
  activeColor,
  running,
  busyMessages = running,
  busyMessageMode,
  disabled,
  sendBlocked,
  pendingAttachments,
  attachmentNotice,
  sendError,
  onOpenModels,
  onOpenConnections,
  onOpenIntegrations,
  onOpenComputerSettings,
  onOpenMicoPc,
  runError,
  runErrorId,
  runErrorFromRoutine,
  runErrorProviderLabel,
  runErrorModelAction,
  onRunErrorPresented,
  onDismissError,
  onRetryError,
  onReviewRunMessage,
  retrying,
  sending,
  fileInputRef,
  onAttachmentPick,
  onRemoveAttachment,
  onSend,
  onStop,
  dictationTranscribe,
  replyTarget,
  replyQuote,
  replyTargetName,
  onClearReply,
  mentionTargets,
  onMentionOpen,
  agentSkills,
  onSlashOpen,
  onSlashAction,
  draftKey,
  retryKey = draftKey,
  enterToSend,
  onImportAgent,
  onOpenVoice,
  onCloseVoice,
  onAskAside,
  approval,
  voiceConversationActive = false,
  voiceShortcutRequested = false,
  onVoiceShortcutConsumed,
  placeholder: customPlaceholder,
  nextPromptRequest,
  newConversation = false,
  onQueuedMessageMoved,
  renderAwaitingReplies,
}: {
  activeName?: string;
  activeColor?: string;
  running: boolean;
  busyMessages?: boolean;
  busyMessageMode?: "queue" | "steer";
  disabled?: boolean;
  sendBlocked?: boolean;
  pendingAttachments: PendingAttachment[];
  attachmentNotice: AttachmentNotice | null;
  sendError: string | null;
  onOpenModels: () => void;
  onOpenConnections: () => void;
  onOpenIntegrations?: () => void;
  onOpenComputerSettings?: () => void;
  /** Opens this Mico's own PC choice (its settings), for the home-offline and unresolved errors. */
  onOpenMicoPc?: () => void;
  runError: string | null;
  runErrorId: string | null;
  runErrorFromRoutine?: boolean;
  runErrorProviderLabel?: string;
  runErrorModelAction?: ReactNode;
  onRunErrorPresented: (runId: string) => void;
  onDismissError: () => void;
  onRetryError?: () => void;
  onReviewRunMessage?: () => void;
  retrying?: boolean;
  sending: boolean;
  fileInputRef: RefObject<HTMLInputElement | null>;
  onAttachmentPick: (files: FileList | readonly File[] | null) => boolean;
  onRemoveAttachment: (attachment: PendingAttachment) => void;
  onSend: (text: string, mentions: ComposerMention[], clientNonce: string, delivery?: "queue" | "steer", origin?: SendOrigin) => Promise<boolean>;
  onStop: () => Promise<void>;
  /** Whether the configured voice provider transcribes audio. Undefined while unknown. */
  dictationTranscribe?: boolean;
  artifactTarget: ArtifactTarget;
  replyTarget?: ThreadMessage | null;
  replyQuote?: string | null;
  replyTargetName?: string;
  onClearReply?: () => void;
  mentionTargets?: ComposerMention[];
  onMentionOpen?: () => void;
  agentSkills?: AgentSkillCatalogEntry[];
  onSlashOpen?: () => void;
  onSlashAction?: (action: SlashActionId) => void;
  draftKey: string;
  retryKey?: string;
  enterToSend: boolean;
  /** When set, a dropped OpenClaw or Hermes folder or backup offers Import or Attach. */
  onImportAgent?: (agent: AgentImportReader) => void;
  onOpenVoice?: () => void;
  onCloseVoice?: () => void;
  onAskAside?: (text: string) => void;
  /** This conversation's approval scope, offered from the add menu. */
  approval?: { botId: string; taskThreadId?: string; mode: ApprovalMode | null };
  voiceConversationActive?: boolean;
  voiceShortcutRequested?: boolean;
  onVoiceShortcutConsumed?: () => void;
  /** Replaces "Message {name}", e.g. in a side conversation or a draft tab. */
  placeholder?: string;
  nextPromptRequest?: NextPromptRequest | null;
  /** A draft tab: no thread exists yet, so main-chat actions and its queue stay hidden. */
  newConversation?: boolean;
  /** A queued message moved to a new conversation of this Mico: open it in the background. */
  onQueuedMessageMoved?: (threadId: string, title: string) => void;
  renderAwaitingReplies?: RenderAwaitingReplies;
}) {
  const { t } = useLingui();
  const rpc = useSpaceRpc();
  const taskScope = useBoundTaskThreadScope();
  const { attempts, scope } = useComposerIdentity();
  const [initialDraft] = useState(() => readComposerContent(draftKey, scope));
  const [draft, setDraft] = useState(initialDraft.text);
  const [selectedMentions, setSelectedMentions] = useState(initialDraft.mentions);
  const [selectedSkill, setSelectedSkill] = useState(initialDraft.skill ?? null);
  const unavailableSkill =
    selectedSkill &&
    !agentSkills?.some(
      (skill) => skill.id === selectedSkill.id && skill.name === selectedSkill.name,
    );
  const mentions = selectedMentions.map(
    (selected) =>
      mentionTargets?.find((candidate) => mentionChipKey(candidate) === mentionChipKey(selected)) ??
      selected,
  );
  // A saved label is not a destination. Never silently fall back to this Mico if
  // the dashboard cannot route a mention, the group left or a routine is unavailable.
  const unavailableMention = selectedMentions.some(
    (selected) =>
      !mentionTargets?.some((candidate) => mentionChipKey(candidate) === mentionChipKey(selected)),
  );
  useEffect(() => {
    if (initialDraft.mentions.some((item) => item.kind === "routine")) onMentionOpen?.();
  }, [initialDraft, onMentionOpen]);
  const [handledPromptId, setHandledPromptId] = useState<string>();
  const promptHintId = useId();
  const submitting = useRef(false);
  const preferences = useGeneralPreferences();
  const defaultDelivery = busyMessageMode ?? preferences.busyMessageMode;
  const [delivery, setDelivery] = useState<"queue" | "steer">(defaultDelivery);
  const [acceptedMode, setAcceptedMode] = useState<"queue" | "steer" | null>(null);
  useEffect(() => { setDelivery(defaultDelivery); setAcceptedMode(null); }, [draftKey, defaultDelivery]);
  useEffect(() => { if (!running) setAcceptedMode(null); }, [running]);
  const sideQuestionBotId = "botId" in artifactTarget ? artifactTarget.botId : null;
  const review = useReviewWorkspace();
  const lastReviewDraft = useRef(0);
  useEffect(() => {
    if (!review?.draft || review.draft.id === lastReviewDraft.current) return;
    const text = review.draft.text;
    if (review.draft.attachment && !onAttachmentPick([review.draft.attachment])) {
      review.consumeDraft(review.draft.id, false);
      return;
    }
    lastReviewDraft.current = review.draft.id;
    setDraft(current => current ? `${current}\n\n${text}` : text);
    review.consumeDraft(review.draft.id);
  }, [review?.draft]);
  const [mentionQuery, setMentionQuery] = useState<string | null>(() => {
    const mentionMatch = /(?:^|\s)@([\w-]*)$/.exec(draft);
    return mentionMatch ? (mentionMatch[1] ?? "") : null;
  });
  const [mentionHighlightKey, setMentionHighlightKey] = useState<string | null>(null);
  const [slashQuery, setSlashQuery] = useState<string | null>(() => {
    const slashMatch = /^\/([^\n]*)$/.exec(draft);
    return slashMatch ? (slashMatch[1] ?? "") : null;
  });
  const phoneCall = useCallSession();
  const onCall = phoneCall !== null || voiceConversationActive;
  const voice = useComposerVoice({
    scope: draftKey,
    botId: "botId" in artifactTarget ? artifactTarget.botId : undefined,
    transcribe: dictationTranscribe,
    blocked: Boolean(disabled || onCall || sending),
    onText: words => updateDraft(appendSpeech(draft, words)),
    onAudio: file => {
      const accepted = onAttachmentPick([file]);
      if (accepted) markEdited();
      return accepted;
    },
  });
  const voiceDraft = appendSpeech(draft, voice.preview);
  const reviewedVoice = useReviewedVoice({
    scope: draftKey,
    botId: "botId" in artifactTarget ? artifactTarget.botId : undefined,
    transcribe: dictationTranscribe,
    blocked: Boolean(
      disabled ||
        sendBlocked ||
        running ||
        sending ||
        onCall ||
        draft ||
        selectedSkill ||
        selectedMentions.length ||
        pendingAttachments.length ||
        voice.state,
    ),
    onSend: (text, nonce) => onSend(text, [], nonce),
  });
  useVoiceShortcut({
    requested: voiceShortcutRequested,
    ready: isAndroidHost() || dictationTranscribe !== undefined,
    blocked: Boolean(
      disabled ||
        sendBlocked ||
        running ||
        sending ||
        onCall ||
        draft ||
        selectedSkill ||
        selectedMentions.length ||
        pendingAttachments.length ||
        voice.state,
    ),
    scope: draftKey,
    consume: onVoiceShortcutConsumed,
    start: reviewedVoice.start,
  });
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [skillPickerOnly, setSkillPickerOnly] = useState(false);
  const editRevision = useRef(0);
  const [agentDrop, setAgentDrop] = useState<{
    agent: AgentImportReader;
    files: readonly File[];
  } | null>(null);
  useEffect(
    () =>
      subscribeComposerDraftAccepted(draftKey, (text) => {
        setDraft((current) => (current === text ? "" : current));
        setSelectedMentions([]);
        setSelectedSkill(null);
        setMentionQuery(null);
        setSlashQuery(null);
      }),
    [draftKey],
  );
  // Shared content from the phone lands here as editable text; Send stays explicit.
  useEffect(
    () =>
      subscribeComposerDraftReplaced(draftKey, (text, completed) => {
        if (completed) {
          setSelectedMentions((current) =>
            current.filter((item) => item.kind !== "routine" || !completed.includes(item.id)),
          );
        } else {
          setDraft(text);
        }
      }),
    [draftKey],
  );
  const replyId = replyTarget?.id ?? null;
  const quote = replyTarget ? (replyQuote ?? null) : null;
  const previousReply = useRef({ id: replyId, quote });
  useEffect(() => {
    if (previousReply.current.id !== replyId || previousReply.current.quote !== quote) {
      editRevision.current += 1;
      attempts.edited(retryKey);
      previousReply.current = { id: replyId, quote };
    }
  }, [attempts, retryKey, replyId, quote]);
  const mobileVoice = useIsMobile();
  const desktopVoice = voice.state !== null && !mobileVoice;
  const {
    textareaRef,
    attachButtonRef,
    composerActionsRef,
    composerBarRef,
    composerFieldRef,
    expanded,
  } = useComposerLayout(voiceDraft, mobileVoice || selectedSkill !== null || selectedMentions.length > 0);
  const recordingVoice = voice.state?.phase === "recording";
  useLayoutEffect(() => {
    const field = textareaRef.current;
    if (recordingVoice && voice.preview && field) field.scrollTop = field.scrollHeight;
  }, [recordingVoice, textareaRef, voice.preview]);
  const [replyAnnouncement, setReplyAnnouncement] = useState("");
  // What the live region currently holds — a send disarming the reply clears
  // "reply" text, while an explicit cancel must keep "Reply cancelled".
  const replyAnnouncementKind = useRef<"reply" | "cancelled" | null>(null);
  const prevReplyTarget = useRef<ThreadMessage | null>(null);
  const mentionListboxId = useId();
  const dragDepth = useRef(0);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const [fileDragActive, setFileDragActive] = useState(false);
  useEffect(() => {
    // The transparent padding passes ordinary clicks through, but remains a file drop target.
    let depth = 0;
    const enter = (event: globalThis.DragEvent) => {
      if (!isFileDrag(event.dataTransfer)) return;
      depth += 1;
      setFileDragActive(true);
    };
    const finish = () => {
      depth = 0;
      dragDepth.current = 0;
      setFileDragActive(false);
      setDraggingFiles(false);
    };
    const leave = () => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) finish();
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", finish);
    window.addEventListener("dragend", finish);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", finish);
      window.removeEventListener("dragend", finish);
    };
  }, []);
  const canSend =
    draft.trim().length > 0 ||
    selectedSkill !== null ||
    selectedMentions.length > 0 ||
    pendingAttachments.length > 0;

  function askAside() {
    if (!sideQuestionBotId || !onAskAside) return;
    setAddMenuOpen(false);
    const text = pendingAttachments.length === 0 ? draft : "";
    if (text) updateDraft("");
    onAskAside(text);
  }

  function markEdited() {
    editRevision.current += 1;
    attempts.edited(retryKey);
  }

  const draftKeyRef = useRef(draftKey);
  draftKeyRef.current = draftKey;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useEffect(() => setAgentDrop(null), [draftKey]);
  useEffect(() => () => { flushComposerDrafts(); }, [draftKey]);

  function pickAttachments(files: FileList | readonly File[] | null) {
    if (!files?.length) return;
    if (onAttachmentPick(files)) markEdited();
  }

  function updateDraft(value: string) {
    markEdited();
    scheduleComposerDraft(draftKey, {
      text: value,
      scope,
      mentions: selectedMentions,
      skill: selectedSkill,
    });
    setDraft(value);
    const mentionMatch = /(?:^|\s)@([\w-]*)$/.exec(value);
    if (mentionMatch && mentionQuery === null) onMentionOpen?.();
    setMentionQuery(mentionMatch ? (mentionMatch[1] ?? "") : null);
    // `/` only at the start of the draft so forced skills expand (`Use skill:` / `/Name` prefix).
    const slashMatch = selectedSkill === null ? /^\/([^\n]*)$/.exec(value) : null;
    const nextSlash = slashMatch ? (slashMatch[1] ?? "") : null;
    if (nextSlash !== null && slashQuery === null) onSlashOpen?.();
    setSlashQuery(nextSlash);
  }

  function focusComposer() {
    textareaRef.current?.focus();
  }

  function updateSelection(text: string, next: ComposerMention[], skill = selectedSkill) {
    writeComposerDraft(draftKey, { text, scope, mentions: next, skill });
    setSelectedMentions(next);
    setSelectedSkill(skill);
  }

  function insertMention(mention: ComposerMention) {
    markEdited();
    const next = draft.replace(/@([\w-]*)$/, "");
    setDraft(next);
    setMentionQuery(null);
    setMentionHighlightKey(null);
    updateSelection(
      next,
      selectedMentions.some((selected) => mentionChipKey(selected) === mentionChipKey(mention))
        ? selectedMentions
        : [...selectedMentions, mention],
    );
    focusComposer();
  }

  function insertSkill(skill: AgentSkillCatalogEntry) {
    markEdited();
    const next = /^\/[^\n]*$/.test(draft) ? "" : draft;
    updateSelection(next, selectedMentions, skill);
    setDraft(next);
    setSlashQuery(null);
    setSkillPickerOnly(false);
  }

  function runSlashAction(action: SlashActionId) {
    markEdited();
    updateSelection("", selectedMentions);
    setDraft("");
    setSlashQuery(null);
    onSlashAction?.(action);
  }

  function removeLastChip() {
    markEdited();
    if (selectedMentions.length > 0) {
      updateSelection(draft, selectedMentions.slice(0, -1));
      return;
    }
    if (selectedSkill) updateSelection(draft, selectedMentions, null);
  }

  const mentionOptions = useMemo(() => {
    if (mentionQuery === null || !mentionTargets?.length) return [];
    const query = mentionQuery.trim().toLowerCase();
    return mentionTargets
      .filter((target) => !query || target.name.toLowerCase().startsWith(query))
      .slice(0, 10);
  }, [mentionQuery, mentionTargets]);

  useEffect(() => {
    setMentionHighlightKey(null);
  }, [mentionQuery]);

  const activeMentionIndex = clampMentionHighlightIndex(
    mentionOptions.findIndex((mention) => mentionChipKey(mention) === mentionHighlightKey),
    mentionOptions.length,
  );
  const mentionPickerOpen = mentionOptions.length > 0;
  const activeMentionOptionId = mentionPickerOpen
    ? `${mentionListboxId}-option-${activeMentionIndex}`
    : undefined;

  const slashSkillOptions = useMemo(() => {
    if (slashQuery === null) return [];
    const query = slashQuery.trim().toLowerCase();
    const skills = agentSkills ?? [];
    return skills
      .filter((skill) => {
        if (!query) return true;
        return (
          skill.name.toLowerCase().includes(query) ||
          skill.description.toLowerCase().includes(query)
        );
      })
      .slice(0, 8);
  }, [agentSkills, slashQuery]);

  const slashActionOptions = useMemo(() => {
    if (slashQuery === null || skillPickerOnly) return [];
    const query = slashQuery.trim().toLowerCase();
    return SLASH_ACTIONS.filter((action) => !query || action.label.toLowerCase().includes(query));
  }, [slashQuery, skillPickerOnly]);

  const showSlashPicker =
    slashQuery !== null &&
    mentionQuery === null &&
    (skillPickerOnly || slashSkillOptions.length > 0 || slashActionOptions.length > 0);

  // A second activation can arrive before the parent disables the button.
  async function stop() {
    if (submitting.current || sending) return;
    submitting.current = true;
    try {
      await onStop();
    } finally {
      submitting.current = false;
    }
  }

  async function send() {
    if (
      sendBlocked ||
      unavailableMention ||
      unavailableSkill ||
      !canSend ||
      submitting.current ||
      sending ||
      disabled ||
      voice.state ||
      reviewedVoice.stage !== "closed"
    )
      return;
    submitting.current = true;
    const revision = editRevision.current;
    const field = textareaRef.current;
    const bounds = field?.getBoundingClientRect();
    const fieldStyle = field && field.ownerDocument.defaultView?.getComputedStyle(field);
    const origin = bounds?.width && bounds.height && fieldStyle
      ? { x: bounds.left + (parseFloat(fieldStyle.paddingLeft) || 0), y: bounds.top + (parseFloat(fieldStyle.paddingTop) || 0) }
      : undefined;
    const text = serializeComposerPrompt(draft, selectedSkill, mentions);
    // A routine has its own request key. Retiring a completed routine must
    // not change the identity of an undelivered message or its uploads.
    const messageMentions = mentions.filter((item) => item.kind !== "routine");
    const content = { text: draft, scope, mentions, skill: selectedSkill };
    // Only persist a receipt when the entire group message survives reload.
    // Files and reply context have a shorter, in-memory lifetime.
    const recoverableGroup =
      !pendingAttachments.length &&
      !replyId &&
      ("groupId" in artifactTarget || messageMentions.some((item) => item.kind === "group"));
    const clientNonce = attempts.start(
      retryKey,
      JSON.stringify([
        serializeComposerPrompt(draft, selectedSkill, messageMentions),
        messageMentions.map(mentionChipKey),
        pendingAttachments.map((file) => file.id),
        replyId,
        quote,
      ]),
      recoverableGroup ? savedMessageNonce(draftKey, content) : undefined,
    );
    const submission = beginComposerDraftSubmission(draftKey, {
      ...content,
      messageNonce: recoverableGroup ? clientNonce : undefined,
    });
    setDraft("");
    setMentionQuery(null);
    setMentionHighlightKey(null);
    setSlashQuery(null);
    setSelectedSkill(null);
    // While the files are still in the field, keep their destination visible too.
    setSelectedMentions(
      pendingAttachments.length && messageMentions.some((item) => item.kind === "group")
        ? messageMentions
        : [],
    );
    try {
      const mode = busyMessages ? delivery : undefined;
      const result = origin
        ? onSend(text, mentions, clientNonce, mode, origin)
        : mode ? onSend(text, mentions, clientNonce, mode) : onSend(text, mentions, clientNonce);
      const accepted = (await result) !== false;
      if (accepted && mode) setAcceptedMode(mode);
      settleComposerDraftSubmission(draftKey, submission, accepted);
      if (accepted) {
        attempts.forget(retryKey, clientNonce);
        return;
      }
    } catch {
      settleComposerDraftSubmission(draftKey, submission, false);
      // A rejected callback leaves acceptance unknown; do not restore a possible send.
      return;
    } finally {
      attempts.settled(retryKey, clientNonce);
      submitting.current = false;
    }
    // Restore only an untouched draft, retaining its nonce for an unchanged retry.
    if (editRevision.current !== revision) return;
    setDraft(draft);
    setSelectedSkill(selectedSkill);
    setSelectedMentions(
      mentions.filter(
        (item) => item.kind !== "routine" || !submission.completedRoutines?.includes(item.id),
      ),
    );
  }

  function handleDragEnter(event: DragEvent<HTMLFieldSetElement>) {
    const dataTransfer = event.dataTransfer;
    if (!isFileDrag(dataTransfer)) return;
    event.preventDefault();
    if (disabled) {
      dragDepth.current = 0;
      setDraggingFiles(false);
      return;
    }
    dragDepth.current += 1;
    setDraggingFiles(true);
  }

  function handleDragOver(event: DragEvent<HTMLFieldSetElement>) {
    const dataTransfer = event.dataTransfer;
    if (!isFileDrag(dataTransfer)) return;
    event.preventDefault();
    dataTransfer.dropEffect = disabled ? "none" : "copy";
    if (disabled) {
      dragDepth.current = 0;
      setDraggingFiles(false);
      return;
    }
    setDraggingFiles(true);
  }

  function handleDragLeave(event: DragEvent<HTMLFieldSetElement>) {
    if (!isFileDrag(event.dataTransfer)) return;
    if (disabled) {
      dragDepth.current = 0;
      setDraggingFiles(false);
      return;
    }
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDraggingFiles(false);
  }

  function handleDrop(event: DragEvent<HTMLFieldSetElement>) {
    const dataTransfer = event.dataTransfer;
    if (!isFileDrag(dataTransfer)) return;
    event.preventDefault();
    dragDepth.current = 0;
    setDraggingFiles(false);
    if (disabled) return;
    const drop = onImportAgent ? captureDrop(dataTransfer) : null;
    if (!drop || !mightBeAgent(drop)) {
      pickAttachments(dataTransfer.files);
      return;
    }
    // The event's file list is emptied once this handler returns.
    const files = drop.files;
    // Reading a large archive takes a while; drop nothing into a chat the user has left.
    const target = draftKey;
    const stillHere = () => mountedRef.current && draftKeyRef.current === target;
    void droppedAgent(drop).then(
      (agent) => {
        if (!stillHere()) return;
        if (agent) setAgentDrop({ agent, files });
        else pickAttachments(files);
      },
      () => {
        if (stillHere()) pickAttachments(files);
      },
    );
  }

  function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const clipboardData = event.clipboardData;
    // Only intercept real FileList pastes; leave text-only / empty-files native.
    if (disabled || !clipboardData || !isFilePaste(clipboardData)) return;
    event.preventDefault();
    pickAttachments(clipboardData.files);
    const text = clipboardData.getData("text/plain");
    if (!text) return;
    const textarea = event.currentTarget;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    updateDraft(`${draft.slice(0, start)}${text}${draft.slice(end)}`);
    const caret = start + text.length;
    window.requestAnimationFrame(() => {
      textareaRef.current?.setSelectionRange(caret, caret);
    });
  }

  const showComposerPlaceholder =
    draft.length === 0 && selectedSkill === null && selectedMentions.length === 0;
  const canSuggest = showComposerPlaceholder && !disabled && !running && !busyMessages && !sending &&
    !onCall && !voice.state && !newConversation && !replyTarget && !runError && !sendError &&
    mentionQuery === null && slashQuery === null;
  const offeredPrompt = useNextChatPrompt(rpc,
    canSuggest && nextPromptRequest && nextPromptRequest.id !== handledPromptId ? nextPromptRequest : null,
  );

  function acceptPrompt() {
    if (!offeredPrompt || textareaRef.current?.value !== "") return;
    setHandledPromptId(offeredPrompt.id);
    updateDraft(offeredPrompt.text);
    focusComposer();
  }

  const replyName = replyTarget ? (replyTargetName ?? previewMessageText(replyTarget)) : "";
  const replyNameRef = useRef(replyName);
  replyNameRef.current = replyName;
  const announceTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(announceTimer.current), []);

  // Arming or retargeting a reply unmounts the control that started it, so
  // focus would drop to <body>; announce on start and when the target changes.
  // The timer lives in a ref: a same-id rerender (e.g. the display name
  // resolving after arming) must not cancel the pending announcement.
  useEffect(() => {
    const prev = prevReplyTarget.current;
    prevReplyTarget.current = replyTarget ?? null;
    if (!replyTarget) {
      // Cancel (or send) within the delay must not let a stale "Replying to"
      // overwrite the cancel announcement — kill the pending timer.
      window.clearTimeout(announceTimer.current);
      // A send disarms the reply without touching the region — drop the stale
      // "Replying to" so it cannot linger or re-announce. An explicit cancel
      // sets "Reply cancelled" in the same event, so only clear "reply" text.
      if (replyAnnouncementKind.current === "reply") {
        replyAnnouncementKind.current = null;
        setReplyAnnouncement("");
      }
      return;
    }
    if (!prev || prev.id !== replyTarget.id) {
      textareaRef.current?.focus();
      // Clear-then-set so a switch between same-author targets re-announces —
      // identical live-region text would otherwise be a no-op.
      setReplyAnnouncement("");
      replyAnnouncementKind.current = null;
      window.clearTimeout(announceTimer.current);
      announceTimer.current = window.setTimeout(() => {
        replyAnnouncementKind.current = "reply";
        setReplyAnnouncement(t`Replying to ${replyNameRef.current}`);
      }, 50);
    }
  }, [replyTarget, replyName, t]);

  const queuePanel = newConversation ? null : <QueuePanel
    target={"botId" in artifactTarget ? { botId: artifactTarget.botId, ...(taskScope ? { taskThreadId: taskScope.taskThreadId } : {}) } : { groupId: artifactTarget.groupId }}
    artifactTarget={artifactTarget} running={running} sending={sending}
    onUseText={text => updateDraft(draft ? `${draft}\n\n${text}` : text)}
    onMoved={onQueuedMessageMoved} renderAwaitingReplies={renderAwaitingReplies} />;

  return (
    <fieldset
      aria-label={t`Message composer`}
      data-dragging={draggingFiles ? "files" : undefined}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      className={`rk-composer relative z-30 m-0 min-w-0 border-0 px-3 pb-4 pt-0 md:px-[max(1.5rem,calc((100%_-_48rem)/2))] md:pb-6 [&>*]:pointer-events-auto ${fileDragActive ? "pointer-events-auto" : "pointer-events-none"} ${
        draggingFiles ? "rounded-[14px] ring-2 ring-inset ring-ring" : ""
      }`}
    >
      {renderAwaitingReplies ? queuePanel : null}
      <ReviewedVoice voice={reviewedVoice} name={activeName} />
      <div role="status" data-testid="composer-announcement" className="sr-only">
        {replyAnnouncement}
      </div>
      {(unavailableMention || unavailableSkill) && (
        <p role="alert" className="mb-1 text-sm text-destructive">
          {unavailableMention
            ? t`Check the mentions in the chat or remove them before sending.`
            : t`Check the skill in the chat or remove it before sending.`}
        </p>
      )}
      <ComposerError
        sendError={sendError}
        runError={runError}
        runErrorId={runErrorId}
        runErrorFromRoutine={runErrorFromRoutine}
        runErrorProviderLabel={runErrorProviderLabel}
        runErrorModelAction={runErrorModelAction}
        onRunErrorPresented={onRunErrorPresented}
        onOpenModels={onOpenModels}
        onOpenConnections={onOpenConnections}
        onOpenIntegrations={onOpenIntegrations}
        onOpenComputerSettings={onOpenComputerSettings}
        onOpenMicoPc={onOpenMicoPc}
        onDismissError={onDismissError}
        onRetryError={onRetryError}
        onReviewRunMessage={onReviewRunMessage}
        // Only into an idle, empty composer, so nothing the person wrote is replaced.
        onDraftContinuation={!disabled && !busyMessages && !sending && !voice.state && !canSend && !replyTarget ? () => {
          updateDraft(t`Continue with the unfinished work. Check the previous results before repeating any actions.`);
          focusComposer();
        } : undefined}
        retrying={retrying}
        textareaRef={textareaRef}
      />
      {replyTarget ? (
        <ComposerReplyPreview
          author={replyName}
          text={previewMessageText(replyTarget)}
          quote={replyQuote}
          attachment={replyAttachment(replyTarget.blocks)}
          target={artifactTarget}
          onDismiss={() => {
            replyAnnouncementKind.current = "cancelled";
            window.clearTimeout(announceTimer.current);
            onClearReply?.();
            setReplyAnnouncement(t`Reply cancelled`);
            textareaRef.current?.focus();
          }}
        />
      ) : null}
      {agentDrop ? (
        <div
          data-testid="agent-drop-choice"
          className="mb-3 flex items-center gap-3 rounded-[14px] border border-border bg-card px-4 py-2"
        >
          <span className="min-w-0 flex-1 text-[13.5px] text-foreground">
            {t`Import this agent as a bot?`}
          </span>
          <Button
            size="sm"
            onClick={() => {
              const { agent } = agentDrop;
              setAgentDrop(null);
              onImportAgent?.(agent);
            }}
          >
            {t`Import`}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              const { files } = agentDrop;
              setAgentDrop(null);
              pickAttachments(files);
            }}
          >
            {t`Attach`}
          </Button>
        </div>
      ) : null}
      <AttachmentFeedback notice={attachmentNotice} />
      {voice.error ? <p role="alert" className="mb-2 px-3 text-sm text-destructive">{voice.error}</p> : null}
      {pendingAttachments.length ? (
        <div className="mb-2 flex max-h-[min(12rem,25dvh)] flex-wrap gap-2 overflow-y-auto p-0.5">
          {pendingAttachments.map((attachment) => (
            <div
              key={attachment.id}
              className={`flex min-w-0 max-w-full items-center gap-2 rounded-full border border-border bg-muted ps-3 text-[13px] text-foreground/75 ${isAttachmentAudioMimeType(attachment.file.type) ? "w-full" : ""}`}
            >
              {isAttachmentAudioMimeType(attachment.file.type) ? <DraftAudioPreview file={attachment.file} /> : attachment.previewUrl ? (
                <img
                  src={attachment.previewUrl}
                  alt={attachment.file.name}
                  className="h-8 w-8 rounded object-cover"
                />
              ) : (
                <Paperclip size={14} strokeWidth={1.8} />
              )}
              <span className={isAttachmentAudioMimeType(attachment.file.type) ? "sr-only" : "max-w-[180px] truncate"} dir="auto">
                {attachment.file.name}
              </span>
              <ComposerRemoveButton
                label={t`Remove ${attachment.file.name}`}
                onRemove={(event) => {
                  markEdited();
                  onRemoveAttachment(attachment);
                  if (event.detail === 0) focusComposer();
                }}
              />
            </div>
          ))}
        </div>
      ) : null}
      {mentionPickerOpen ? (
        <div
          id={mentionListboxId}
          role="listbox"
          aria-label={t`Mentions`}
          data-testid="mention-picker"
          className="mb-2 overflow-hidden rounded-[14px] border border-border bg-muted animate-in fade-in-0 slide-in-from-bottom-1 duration-150 motion-reduce:animate-none"
        >
          {mentionOptions.map((mention, index) => {
            const optionId = `${mentionListboxId}-option-${index}`;
            const highlighted = index === activeMentionIndex;
            return (
              <button
                id={optionId}
                key={mentionChipKey(mention)}
                type="button"
                role="option"
                aria-selected={highlighted}
                aria-label={t`@${mention.name}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => insertMention(mention)}
                // Opening the list under a stationary pointer must not steal the keyboard highlight.
                onMouseMove={() => setMentionHighlightKey(mentionChipKey(mention))}
                className={`flex w-full items-start gap-3 px-4 py-2.5 text-start hover:bg-accent ${
                  highlighted ? "bg-accent" : ""
                }`}
              >
                <MentionOptionIcon mention={mention} />
                <span className="min-w-0">
                  <span dir="auto" className="block text-[14px] text-foreground">
                    @{mention.name}
                  </span>
                  {mention.subtitle ? (
                    <span dir="auto" className="block truncate text-[12.5px] text-muted-foreground">
                      {mention.subtitle}
                    </span>
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
      ) : null}
      {showSlashPicker ? (
        <div
          data-testid="slash-picker"
          className="mb-2 overflow-hidden rounded-[14px] border border-border bg-muted"
        >
          {skillPickerOnly && <div className="flex items-center justify-between gap-2 px-4 py-2">
            <span className="text-xs text-muted-foreground">{t`Choose a skill`}</span>
            <Button variant="ghost" size="icon-sm" aria-label={t`Close skills`} onClick={() => { setSlashQuery(null); setSkillPickerOnly(false); }}><X className="size-3.5" /></Button>
          </div>}
          {skillPickerOnly && slashSkillOptions.length === 0 && <p className="px-4 pb-3 text-xs text-muted-foreground">{t`No skills available for this Mico. Add them in chat settings.`}</p>}
          {slashSkillOptions.map((skill) => (
            <button
              key={skill.id}
              type="button"
              aria-label={t`Skill ${skill.name}`}
              onClick={() => insertSkill(skill)}
              className="flex w-full items-start gap-3 px-4 py-2.5 text-start hover:bg-accent"
            >
              <Box size={16} strokeWidth={1.7} className="mt-0.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0">
                <span dir="auto" className="block text-[14px] text-foreground">
                  {skill.name}
                </span>
                <span dir="auto" className="block truncate text-[12.5px] text-muted-foreground">
                  {truncateSlashDescription(skill.description)}
                </span>
              </span>
            </button>
          ))}
          {slashActionOptions.map((action) => {
            const label = slashActionLabel(action.id);
            return (
              <button
                key={action.id}
                type="button"
                aria-label={label}
                onClick={() => runSlashAction(action.id)}
                className="flex w-full items-center gap-3 px-4 py-2.5 text-start hover:bg-accent"
              >
                <Settings size={16} strokeWidth={1.7} className="shrink-0 text-muted-foreground" />
                <span className="text-[14px] text-foreground">{label}</span>
              </button>
            );
          })}
        </div>
      ) : null}
      <div
        ref={composerBarRef}
        data-testid="composer-bar"
        data-expanded={expanded}
        className={`rk-composer-surface relative isolate grid grid-cols-[auto_minmax(0,1fr)_auto] content-end items-center border border-border pe-2.5 ps-3 transition-colors focus-within:border-input max-md:rounded-3xl max-md:border-transparent max-md:bg-muted max-md:pe-2 max-md:ps-2 max-md:focus-within:border-transparent ${desktopVoice ? "rounded-xl bg-card" : voice.state ? "rounded-[26px] bg-muted/70" : "rounded-[26px] bg-background"} ${
          expanded ? "gap-x-2 gap-y-2 pb-[9px] pt-3" : "gap-x-3.5 py-[9px]"
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={ATTACHMENT_ACCEPT}
          className="hidden"
          onChange={(event) => pickAttachments(event.target.files)}
        />
        {voice.state && mobileVoice ? (
          <Button type="button" variant="ghost" size="icon" className="col-start-1 row-start-2 size-11 rounded-full text-muted-foreground"
            aria-label={t`Discard recording`} onClick={voice.cancel}><Trash2 size={17} aria-hidden /></Button>
        ) : <DropdownMenu open={addMenuOpen} onOpenChange={setAddMenuOpen}>
        <DropdownMenuTrigger
          render={<Button variant="ghost" size="icon" />}
          ref={attachButtonRef}
          aria-label={t`Add to message`}
          disabled={disabled || desktopVoice}
          className={`rk-composer-utility col-start-1 size-10 shrink-0 rounded-full border-0 text-foreground transition-colors hover:bg-accent max-md:-ms-1.5 md:size-7 md:bg-muted md:text-muted-foreground md:hover:text-foreground ${
            expanded ? "row-start-2" : ""
          }`}
        >
          <Plus size={16} strokeWidth={2} className="max-md:size-6" />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="top" align="start" sideOffset={8} className="w-68 max-w-[calc(100vw-2rem)] p-1.5" aria-label={t`Add to message`}>
          <DropdownMenuItem className="min-h-8 gap-2" onClick={() => {
            setAddMenuOpen(false);
            const input = fileInputRef.current;
            if (input) { input.accept = ATTACHMENT_ACCEPT; input.click(); }
          }}><FileIcon aria-hidden="true" />{t`Attach files`}</DropdownMenuItem>
          <DropdownMenuItem className="min-h-8 gap-2" onClick={() => {
            setAddMenuOpen(false);
            onSlashOpen?.(); setMentionQuery(null); setSkillPickerOnly(true); setSlashQuery("");
            requestAnimationFrame(() => requestAnimationFrame(() => focusComposer()));
          }}><Puzzle aria-hidden="true" />{t`Use a skill`}</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem className="min-h-8 gap-2" disabled={!sideQuestionBotId || !onAskAside} onClick={askAside}>
            <MessageCircleQuestion aria-hidden="true" />{t`Ask aside`}
          </DropdownMenuItem>
          {onOpenVoice ? (
            <DropdownMenuItem className="min-h-8 gap-2"
              disabled={disabled || sending || onCall || voice.state !== null || reviewedVoice.stage !== "closed"}
              onClick={() => { setAddMenuOpen(false); onOpenVoice(); }}>
              <AudioLines aria-hidden="true" />{t`Voice`}
            </DropdownMenuItem>
          ) : null}
          {approval ? <>
            <DropdownMenuSeparator />
            <ComposerApprovals {...approval} onDone={() => setAddMenuOpen(false)} />
          </> : null}
          {busyMessages ? <>
            <DropdownMenuSeparator />
            <DropdownMenuRadioGroup aria-label={t`Send message to`} value={delivery}
              onValueChange={value => { setDelivery(value as "queue" | "steer"); setAddMenuOpen(false); }}>
              <DropdownMenuRadioItem value="queue" disabled={sending || disabled} className="min-h-8">
                {t`After this task`}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="steer" disabled={sending || disabled} className="min-h-8">
                {t`Update current task`}
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </> : null}
        </DropdownMenuContent>
        </DropdownMenu>}
        <div
          ref={composerFieldRef}
          className={`flex min-w-0 flex-wrap items-end gap-1.5 ${
            expanded ? "col-span-3 row-start-1 px-1.5" : "col-start-2"
          }`}
        >
          {selectedSkill ? (
            <ComposerChip
              data-testid="skill-chip"
              icon={
                <Box size={13} strokeWidth={1.7} className="shrink-0 text-muted-foreground/70" />
              }
              label={selectedSkill.name}
              removeLabel={t`Remove skill ${selectedSkill.name}`}
              onRemove={(event) => {
                markEdited();
                if (event.detail === 0) focusComposer();
                updateSelection(draft, selectedMentions, null);
              }}
            />
          ) : null}
          {mentions.map((mention) => (
            <ComposerChip
              key={mentionChipKey(mention)}
              data-testid="mention-chip"
              data-mention-kind={mention.kind}
              icon={<MentionChipIcon mention={mention} />}
              label={mention.name}
              removeLabel={t`Remove mention ${mention.name}`}
              onRemove={(event) => {
                markEdited();
                if (event.detail === 0) focusComposer();
                updateSelection(
                  draft,
                  selectedMentions.filter(
                    (selected) => mentionChipKey(selected) !== mentionChipKey(mention),
                  ),
                );
              }}
            />
          ))}
          <textarea
            data-guest-allowed
            ref={textareaRef}
            value={voiceDraft}
            readOnly={voice.state !== null}
            onChange={(event) => updateDraft(event.target.value)}
            onFocus={() => { if (mentionQuery !== null) onMentionOpen?.(); }}
            onPaste={handlePaste}
            onKeyDown={(event) => {
              if (voice.state) {
                if (event.key === "Escape") voice.cancel();
                if (event.key === "Enter" && !event.nativeEvent.isComposing) voice.finish();
                if (event.key === "Escape" || event.key === "Enter") event.preventDefault();
                return;
              }
              if (offeredPrompt && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
                !event.nativeEvent.isComposing && event.keyCode !== 229 && event.currentTarget.value === "") {
                if (event.key === "Tab") {
                  event.preventDefault();
                  acceptPrompt();
                  return;
                }
                if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  setHandledPromptId(offeredPrompt.id);
                  return;
                }
              }
              if (
                event.key === "Backspace" &&
                draft.length === 0 &&
                (selectedSkill !== null || selectedMentions.length > 0)
              ) {
                event.preventDefault();
                removeLastChip();
                return;
              }
              const action = resolveMentionPickerKey({
                key: event.key,
                shiftKey: event.shiftKey,
                ctrlKey: event.ctrlKey,
                metaKey: event.metaKey,
                enterToSend,
                isComposing: event.nativeEvent.isComposing || event.keyCode === 229,
                optionCount: mentionOptions.length,
                highlightedIndex: activeMentionIndex,
              });
              if (action.type === "complete") {
                const mention = mentionOptions[action.index];
                if (!mention) return;
                event.preventDefault();
                insertMention(mention);
                return;
              }
              if (action.type === "move") {
                event.preventDefault();
                setMentionHighlightKey(mentionChipKey(mentionOptions[action.index]!));
                return;
              }
              if (action.type === "dismiss") {
                event.preventDefault();
                setMentionQuery(null);
                setMentionHighlightKey(null);
                return;
              }
              if (action.type === "send") {
                event.preventDefault();
                void send();
              }
            }}
            disabled={disabled}
            placeholder={
              voice.state && mobileVoice
                ? voice.state.phase === "starting" ? undefined : voice.transcriptAfterStop ? t`Text appears when you stop recording` : t`Listening…`
                : showComposerPlaceholder
                ? offeredPrompt?.text ?? customPlaceholder ?? (activeName
                  ? t`Message ${activeName}`
                  : t`Message…`)
                : undefined
            }
            aria-label={customPlaceholder ?? (activeName ? t`Message ${activeName}` : t`Message`)}
            aria-describedby={offeredPrompt ? promptHintId : undefined}
            role="combobox"
            aria-autocomplete="list"
            aria-haspopup="listbox"
            aria-expanded={mentionPickerOpen}
            aria-controls={mentionPickerOpen ? mentionListboxId : undefined}
            aria-activedescendant={activeMentionOptionId}
            name="chat-message"
            autoComplete="off"
            dir="auto"
            rows={1}
            className="rk-scroll max-h-25 min-h-[24px] min-w-[8rem] flex-1 resize-none overflow-y-auto bg-transparent py-0.5 text-body1 text-foreground outline-none placeholder:text-muted-foreground disabled:opacity-40 max-md:text-[16px]/[22px]"
          />
          {offeredPrompt ? (
            <>
              <span className="sr-only" id={promptHintId}>
                {offeredPrompt.text}{" "}{t`Press Tab to use the suggestion or Escape to dismiss it.`}
              </span>
              <Button type="button" variant="ghost" size="sm" className="h-6 shrink-0 px-1.5 text-xs text-muted-foreground"
                aria-label={t`Use suggested message`} onMouseDown={event => event.preventDefault()} onClick={acceptPrompt}>
                <kbd>Tab</kbd>
              </Button>
            </>
          ) : null}
        </div>
        {voice.state && mobileVoice ? <div className="col-start-2 row-start-2 min-w-0"><ComposerVoiceStrip voice={voice} /></div> : null}
        <div
          ref={composerActionsRef}
          className={`col-start-3 flex shrink-0 items-center gap-1.5 justify-self-end ${
            expanded ? "row-start-2" : ""
          }`}
        >
          {desktopVoice ? <ComposerVoiceStrip voice={voice} compact /> : (
            <ComposerVoiceButton voice={voice} disabled={disabled || sending || onCall || reviewedVoice.stage !== "closed"} />
          )}
          {!voice.state ? running && busyMessages && !canSend ? (
            <Button type="button" variant="ghost" size="icon" aria-label={t`Stop`} data-guest-allowed
              title={t`Stop`} disabled={sending} onClick={() => void stop()}
              className="rk-chat-control rk-composer-primary size-10 shrink-0 rounded-full bg-foreground text-background hover:bg-foreground/85 hover:text-background md:size-7">
              <Square size={12} strokeWidth={0} fill="currentColor" className="max-md:size-3.5" aria-hidden />
            </Button>
          ) : !running && !canSend && onOpenVoice && !sending && !disabled && (!onCall || voiceConversationActive) ? (
            <Button type="button" variant="ghost" size="icon"
              data-testid="composer-voice-conversation"
              aria-label={voiceConversationActive ? t`End voice conversation` : t`Start voice conversation`}
              title={voiceConversationActive ? t`End voice conversation` : t`Start voice conversation`}
              disabled={reviewedVoice.stage !== "closed" || (voiceConversationActive && !onCloseVoice)}
              onClick={() => voiceConversationActive ? onCloseVoice?.() : onOpenVoice()}
              className="rk-composer-primary size-10 shrink-0 rounded-full bg-foreground text-background hover:bg-foreground/85 hover:text-background md:size-7">
              {voiceConversationActive ? <X size={16} className="max-md:size-5" aria-hidden /> : <AudioLines size={16} className="max-md:size-5" aria-hidden />}
            </Button>
          ) : (
            <Button type="button" size="icon" data-guest-allowed
              aria-label={busyMessages ? delivery === "queue" ? t`Add to queue` : t`Update current task` : t`Send`}
              title={busyMessages ? delivery === "queue" ? t`Send when this task finishes` : t`Update current task` : t`Send`}
              disabled={sending || sendBlocked || unavailableMention || unavailableSkill || !canSend || disabled || reviewedVoice.stage !== "closed"}
              onClick={send}
              className="rk-chat-control size-10 shrink-0 rounded-full disabled:bg-primary-disabled disabled:text-foreground/30 disabled:opacity-100 md:size-7">
              <ArrowUp size={16} strokeWidth={2.2} className="max-md:size-5" aria-hidden />
            </Button>
          ) : null}
        </div>
      </div>
      {renderAwaitingReplies ? null : queuePanel}
      {busyMessages && acceptedMode ? <span className="sr-only" role="status">{acceptedMode === "queue" ? t`Message saved in the queue.` : t`Instructions sent to the current task.`}</span> : null}

    </fieldset>
  );
});
