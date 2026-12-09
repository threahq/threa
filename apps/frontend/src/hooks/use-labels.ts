import { useMemo } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { useActionMutation } from "@/hooks/use-action-mutation"
import { toast } from "sonner"
import { useLabelService } from "@/contexts"
import { db, type CachedLabel, type CachedLabelAssignment, type CachedStream } from "@/db"
import { useWorkspaceLabels, useWorkspaceLabelAssignments, useWorkspaceStreams } from "@/stores/workspace-store"
import { useCurrentWorkspaceUserId } from "./use-current-workspace-user-id"
import { LabelableResourceTypes, StreamTypes } from "@threahq/types"
import { hiddenStreamIds } from "@/lib/streams"
import type {
  CreateLabelInput,
  Label,
  LabelAssignment,
  LabelableResourceType,
  LabeledMessage,
  UpdateLabelInput,
} from "@threahq/types"

export type { CachedLabel, CachedLabelAssignment }

export const labelKeys = {
  all: ["labels"] as const,
  list: (workspaceId: string) => ["labels", workspaceId] as const,
  messages: (workspaceId: string, labelId: string) => ["labels", workspaceId, labelId, "messages"] as const,
}

export function assignmentId(
  workspaceId: string,
  resourceType: LabelableResourceType,
  resourceId: string,
  labelId: string,
  userId: string
): string {
  return `${workspaceId}:${resourceType}:${resourceId}:${labelId}:${userId}`
}

export function assignmentToCached(assignment: LabelAssignment): CachedLabelAssignment {
  return {
    id: assignmentId(
      assignment.workspaceId,
      assignment.resourceType,
      assignment.resourceId,
      assignment.labelId,
      assignment.userId
    ),
    workspaceId: assignment.workspaceId,
    labelId: assignment.labelId,
    resourceType: assignment.resourceType,
    resourceId: assignment.resourceId,
    actorType: assignment.actorType,
    userId: assignment.userId,
    assignedAt: assignment.assignedAt,
    _cachedAt: Date.now(),
  }
}

function labelToCached(label: Label): CachedLabel {
  return {
    id: label.id,
    workspaceId: label.workspaceId,
    creatorActorType: label.creatorActorType,
    creatorUserId: label.creatorUserId,
    name: label.name,
    slug: label.slug,
    color: label.color,
    emoji: label.emoji,
    description: label.description,
    createdAt: label.createdAt,
    updatedAt: label.updatedAt,
    archivedAt: label.archivedAt,
    _cachedAt: Date.now(),
  }
}

async function persistLabel(label: Label): Promise<void> {
  await db.labels.put(labelToCached(label))
}

async function removeLabel(_workspaceId: string, labelId: string): Promise<void> {
  await db.labels.delete(labelId)
}

async function persistAssignment(assignment: LabelAssignment): Promise<void> {
  await db.labelAssignments.put(assignmentToCached(assignment))
}

async function removeAssignment(
  workspaceId: string,
  resourceType: LabelableResourceType,
  resourceId: string,
  labelId: string,
  userId: string
): Promise<void> {
  await db.labelAssignments.delete(assignmentId(workspaceId, resourceType, resourceId, labelId, userId))
}

export async function reconcileLabels(
  workspaceId: string,
  labels: Label[],
  assignments: LabelAssignment[],
  staleBefore = Date.now()
): Promise<void> {
  const labelIds = new Set(labels.map((l) => l.id))
  const assignmentKeys = new Set(
    assignments.map((a) => assignmentId(a.workspaceId, a.resourceType, a.resourceId, a.labelId, a.userId))
  )

  const existingLabels = await db.labels.where("workspaceId").equals(workspaceId).toArray()
  const existingAssignments = await db.labelAssignments.where("workspaceId").equals(workspaceId).toArray()

  const labelsToDelete = existingLabels
    .filter((row) => row._cachedAt < staleBefore && !labelIds.has(row.id))
    .map((row) => row.id)
  const assignmentsToDelete = existingAssignments
    .filter((row) => row._cachedAt < staleBefore && !assignmentKeys.has(row.id))
    .map((row) => row.id)

  await db.transaction("rw", db.labels, db.labelAssignments, async () => {
    if (labelsToDelete.length > 0) await db.labels.bulkDelete(labelsToDelete)
    if (assignmentsToDelete.length > 0) await db.labelAssignments.bulkDelete(assignmentsToDelete)
    if (labels.length > 0) await db.labels.bulkPut(labels.map(labelToCached))
    if (assignments.length > 0) await db.labelAssignments.bulkPut(assignments.map(assignmentToCached))
  })
}

export function useLabelsSync(workspaceId: string) {
  const labelService = useLabelService()

  return useQuery({
    queryKey: labelKeys.list(workspaceId),
    queryFn: async () => {
      const fetchStartedAt = Date.now()
      const res = await labelService.list(workspaceId)
      await reconcileLabels(workspaceId, res.labels, res.assignments, fetchStartedAt)
      return res
    },
    staleTime: Infinity,
    refetchOnMount: true,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    enabled: !!workspaceId,
  })
}

export interface LabelViewerContext {
  currentUserId: string | null
  myLabels: CachedLabel[]
}

export function useLabelsView(workspaceId: string): LabelViewerContext {
  const labels = useWorkspaceLabels(workspaceId)
  const currentUserId = useCurrentWorkspaceUserId(workspaceId)

  return useMemo(() => {
    const myLabels = labels.filter((l) => !l.archivedAt).sort((a, b) => a.name.localeCompare(b.name))
    return { currentUserId, myLabels }
  }, [labels, currentUserId])
}

export function useCreateLabel(workspaceId: string) {
  const labelService = useLabelService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: (input: CreateLabelInput) => labelService.create(workspaceId, input),
    showResult: (label) => {
      void persistLabel(label)
      queryClient.invalidateQueries({ queryKey: labelKeys.list(workspaceId) })
    },
  })
}

export function useUpdateLabel(workspaceId: string) {
  const labelService = useLabelService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: ({ labelId, input }: { labelId: string; input: UpdateLabelInput }) =>
      labelService.update(workspaceId, labelId, input),
    showResult: (label) => {
      void persistLabel(label)
      queryClient.invalidateQueries({ queryKey: labelKeys.list(workspaceId) })
    },
  })
}

export function useDeleteLabel(workspaceId: string) {
  const labelService = useLabelService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: (labelId: string) => labelService.delete(workspaceId, labelId),
    showResult: (_res, labelId) => {
      void removeLabel(workspaceId, labelId)
      queryClient.invalidateQueries({ queryKey: labelKeys.list(workspaceId) })
    },
  })
}

export interface ResourceLabelState {
  labels: CachedLabel[]
  myLabelIds: Set<string>
}

export function useResourceLabelAssignments(
  workspaceId: string,
  resourceType: LabelableResourceType,
  resourceId: string
): ResourceLabelState {
  const assignments = useWorkspaceLabelAssignments(workspaceId)
  const labels = useWorkspaceLabels(workspaceId)

  return useMemo(() => {
    const labelById = new Map(labels.map((l) => [l.id, l]))
    const applied: CachedLabel[] = []
    const myLabelIds = new Set<string>()
    for (const assignment of assignments) {
      if (assignment.resourceType !== resourceType || assignment.resourceId !== resourceId) continue
      const label = labelById.get(assignment.labelId)
      if (!label || label.archivedAt) continue
      if (!myLabelIds.has(label.id)) applied.push(label)
      myLabelIds.add(label.id)
    }
    applied.sort((a, b) => a.name.localeCompare(b.name))
    return { labels: applied, myLabelIds }
  }, [assignments, labels, resourceType, resourceId])
}

export interface AssignLabelInput {
  labelId: string
  resourceType: LabelableResourceType
  resourceId: string
}

export function useAssignLabel(workspaceId: string) {
  const labelService = useLabelService()
  const queryClient = useQueryClient()

  return useActionMutation({
    mutationFn: ({ labelId, resourceType, resourceId }: AssignLabelInput) =>
      labelService.assign(workspaceId, labelId, { resourceType, resourceId }),
    showResult: (assignment) => {
      void persistAssignment(assignment)
      queryClient.invalidateQueries({ queryKey: labelKeys.list(workspaceId) })
    },
    onError: () => toast.error("Failed to apply label"),
  })
}

export function useUnassignLabel(workspaceId: string) {
  const labelService = useLabelService()
  const queryClient = useQueryClient()
  const currentUserId = useCurrentWorkspaceUserId(workspaceId)

  return useActionMutation({
    mutationFn: ({ labelId, resourceType, resourceId }: AssignLabelInput) =>
      labelService.unassign(workspaceId, labelId, { resourceType, resourceId }).then(() => ({
        labelId,
        resourceType,
        resourceId,
      })),
    showResult: ({ labelId, resourceType, resourceId }) => {
      if (currentUserId) void removeAssignment(workspaceId, resourceType, resourceId, labelId, currentUserId)
      queryClient.invalidateQueries({ queryKey: labelKeys.list(workspaceId) })
    },
    onError: () => toast.error("Failed to remove label"),
  })
}

function streamActivityTime(stream: CachedStream): number {
  return new Date(stream.lastMessagePreview?.createdAt ?? stream.createdAt).getTime()
}

export function selectLabelStreams(
  assignments: CachedLabelAssignment[],
  streams: CachedStream[],
  labelId: string
): CachedStream[] {
  const streamIds = new Set<string>()
  for (const assignment of assignments) {
    if (assignment.resourceType !== LabelableResourceTypes.STREAM) continue
    if (assignment.labelId === labelId) streamIds.add(assignment.resourceId)
  }
  if (streamIds.size === 0) return []
  const hidden = hiddenStreamIds(streams)
  return streams
    .filter(
      (stream) =>
        streamIds.has(stream.id) && !stream.archivedAt && (stream.type === StreamTypes.DOC || !hidden.has(stream.id))
    )
    .sort((a, b) => streamActivityTime(b) - streamActivityTime(a))
}

export function selectLabeledStreamIds(assignments: CachedLabelAssignment[], labelIds: string[]): Set<string> | null {
  if (labelIds.length === 0) return null
  const wanted = new Set(labelIds)
  const streamIds = new Set<string>()
  for (const assignment of assignments) {
    if (assignment.resourceType !== LabelableResourceTypes.STREAM) continue
    if (wanted.has(assignment.labelId)) streamIds.add(assignment.resourceId)
  }
  return streamIds
}

export function useLabelStreams(workspaceId: string, labelId: string): CachedStream[] {
  const assignments = useWorkspaceLabelAssignments(workspaceId)
  const streams = useWorkspaceStreams(workspaceId)
  return useMemo(() => selectLabelStreams(assignments, streams, labelId), [assignments, streams, labelId])
}

export function useLabelMessages(workspaceId: string, labelId: string) {
  const labelService = useLabelService()
  return useQuery<LabeledMessage[]>({
    queryKey: labelKeys.messages(workspaceId, labelId),
    queryFn: () => labelService.listMessages(workspaceId, labelId),
    enabled: !!workspaceId && !!labelId,
    staleTime: 30_000,
  })
}
