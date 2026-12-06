/*
Copyright 2026 MACET, s.r.o. (psst)

SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
Please see LICENSE files in the repository root for full details.
*/

/** PSST (R-2701, part A): communities on top of the js-sdk — creation, children, admins, removal, joining. */

import { EventType, type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";
import { KnownMembership } from "matrix-js-sdk/src/types";
import { logger } from "matrix-js-sdk/src/logger";

import { _t } from "../../languageHandler";
import { createChannel, channelStateOfRoom } from "../rooms/channelEvents";
import { restrictedJoinRuleContent } from "../rooms/channels";
import {
    announcementsChildContent,
    communityCreateOptions,
    communityStateContent,
    offersOpenToMembers,
    parseCommunityState,
    parseSpaceChild,
    powerLevelPlan,
    PSST_COMMUNITY_ADMIN_LEVEL,
    PSST_COMMUNITY_EVENT_TYPE,
    PSST_COMMUNITY_STATE_VERSION,
    type PsstCommunityCreationRequest,
    type PsstCommunityState,
    type PsstKickInfo,
    type PsstRoomPowerInfo,
    REMOVED_LINK_CONTENT,
    removalPlan,
    spaceChildContent,
    spaceParentContent,
    validateCommunityRequest,
    viaServerOf,
} from "./communities";

export function communityStateOfRoom(space: Room | null | undefined): PsstCommunityState | null {
    return parseCommunityState(space?.currentState.getStateEvents(PSST_COMMUNITY_EVENT_TYPE, "")?.getContent());
}

/** The announcements channel of a community, if it has one. */
export function announcementsRoomIdOf(space: Room | null | undefined): string | undefined {
    return communityStateOfRoom(space)?.announcementsRoomId;
}

/** The room IDs listed by live `m.space.child` events of the space. */
export function childRoomIds(space: Room): string[] {
    return space.currentState
        .getStateEvents(EventType.SpaceChild)
        .filter((ev) => parseSpaceChild(ev.getContent()) !== null)
        .map((ev) => ev.getStateKey()!)
        .filter((id) => !!id);
}

function via(client: MatrixClient): string[] {
    return [viaServerOf(client.getSafeUserId())];
}

/** The power level of a user in a room (also when they are not a member). */
function levelOf(room: Room, userId: string): number {
    const member = room.getMember(userId);
    if (member) return member.powerLevel;
    const content = room.currentState.getStateEvents(EventType.RoomPowerLevels, "")?.getContent() ?? {};
    const users = (content["users"] ?? {}) as Record<string, unknown>;
    const level = users[userId] ?? content["users_default"];
    return typeof level === "number" ? level : 0;
}

/** Whether the user is a community admin (PL 100 in the space). */
export function isCommunityAdmin(space: Room, userId: string): boolean {
    return (space.getMember(userId)?.powerLevel ?? 0) >= PSST_COMMUNITY_ADMIN_LEVEL;
}

/** Whether the user may add or remove children: community admins only. */
export function canManageChildren(space: Room, userId: string): boolean {
    return (
        space.getMyMembership() === KnownMembership.Join &&
        isCommunityAdmin(space, userId) &&
        space.currentState.maySendStateEvent(EventType.SpaceChild, userId)
    );
}

export type PsstCommunityCreationResult =
    | { ok: true; spaceId: string; announcementsRoomId?: string }
    | { ok: false; error: "invalid" | "avatar_failed" | "space_failed" };

/**
 * 1. the space, 2. the announcements channel (restricted to the space, with its discussion room), 3. the child /
 * parent links, 4. `eu.macet.psst.community`. When the channel fails, the community still exists (without
 * announcements) — `announcementsRoomId` is then undefined.
 */
export async function createCommunity(
    client: MatrixClient,
    request: PsstCommunityCreationRequest,
    avatar?: File,
): Promise<PsstCommunityCreationResult> {
    if (validateCommunityRequest(request).length > 0) return { ok: false, error: "invalid" };
    let avatarMxc: string | undefined;
    if (avatar) {
        try {
            avatarMxc = (await client.uploadContent(avatar)).content_uri;
        } catch (e) {
            logger.warn("psst: uploading the community icon failed", e);
            return { ok: false, error: "avatar_failed" };
        }
    }
    let spaceId: string;
    try {
        spaceId = (await client.createRoom(communityCreateOptions(request, avatarMxc))).room_id;
    } catch (e) {
        logger.warn("psst: creating the community space failed", e);
        return { ok: false, error: "space_failed" };
    }
    const servers = via(client);
    const channel = await createChannel(client, {
        name: _t("psst_communities|announcements_name"),
        topic: "",
        access: "invite_only",
        aliasLocalPart: "",
        creatorUserId: request.creatorUserId,
        communityRoomId: spaceId,
    });
    if (!channel.ok) {
        logger.warn("psst: creating the announcements channel failed", channel.error);
        return { ok: true, spaceId };
    }
    const announcementsRoomId = channel.channelRoomId;
    try {
        await client.sendStateEvent(
            spaceId,
            EventType.SpaceChild,
            announcementsChildContent(servers),
            announcementsRoomId,
        );
        await client.sendStateEvent(announcementsRoomId, EventType.SpaceParent, spaceParentContent(servers), spaceId);
        await client.sendStateEvent(
            spaceId,
            PSST_COMMUNITY_EVENT_TYPE as never,
            communityStateContent({ version: PSST_COMMUNITY_STATE_VERSION, announcementsRoomId }) as never,
            "",
        );
    } catch (e) {
        logger.warn("psst: linking the announcements channel failed", e);
    }
    return { ok: true, spaceId, announcementsRoomId };
}

/**
 * Adds an existing room (or one just created) as a child; also sets the canonical parent when the user may, and —
 * when asked and possible — opens an `invite` room to the community members (`restricted` to the space).
 */
export async function addChildToCommunity(
    client: MatrixClient,
    space: Room,
    roomId: string,
    options: { openToMembers?: boolean } = {},
): Promise<void> {
    const servers = via(client);
    await client.sendStateEvent(space.roomId, EventType.SpaceChild, spaceChildContent({ via: servers }), roomId);
    const room = client.getRoom(roomId);
    const me = client.getSafeUserId();
    // a room created a moment ago may not be synced yet: its creator may set the parent, so just try
    const mayParent = room
        ? room.getMyMembership() === KnownMembership.Join &&
          room.currentState.maySendStateEvent(EventType.SpaceParent, me)
        : true;
    if (mayParent) {
        try {
            await client.sendStateEvent(roomId, EventType.SpaceParent, spaceParentContent(servers), space.roomId);
        } catch (e) {
            logger.warn("psst: setting the community parent failed", e);
        }
    }
    if (
        room &&
        options.openToMembers &&
        offersOpenToMembers(room.getJoinRule(), room.currentState.maySendStateEvent(EventType.RoomJoinRules, me))
    ) {
        await client.sendStateEvent(
            roomId,
            EventType.RoomJoinRules,
            restrictedJoinRuleContent(space.roomId) as never,
            "",
        );
    }
}

/** Removes a child: empty `m.space.child`, and empty `m.space.parent` when allowed. */
export async function removeChildFromCommunity(client: MatrixClient, space: Room, roomId: string): Promise<void> {
    await client.sendStateEvent(space.roomId, EventType.SpaceChild, REMOVED_LINK_CONTENT, roomId);
    const room = client.getRoom(roomId);
    const me = client.getSafeUserId();
    if (
        room?.getMyMembership() === KnownMembership.Join &&
        room.currentState.getStateEvents(EventType.SpaceParent, space.roomId) &&
        room.currentState.maySendStateEvent(EventType.SpaceParent, me)
    ) {
        try {
            await client.sendStateEvent(roomId, EventType.SpaceParent, REMOVED_LINK_CONTENT, space.roomId);
        } catch (e) {
            logger.warn("psst: removing the community parent failed", e);
        }
    }
}

/**
 * The rooms of a community the actor knows: the space, its children and the discussion rooms of channel children
 * (the announcements channel included).
 */
export function communityRooms(client: MatrixClient, space: Room): Room[] {
    const rooms: Room[] = [space];
    const seen = new Set([space.roomId]);
    const add = (id: string | undefined): void => {
        if (!id || seen.has(id)) return;
        seen.add(id);
        const room = client.getRoom(id);
        if (room) rooms.push(room);
    };
    const ids = childRoomIds(space);
    const announcements = announcementsRoomIdOf(space);
    if (announcements && !ids.includes(announcements)) ids.unshift(announcements);
    for (const id of ids) {
        add(id);
        add(channelStateOfRoom(client.getRoom(id))?.discussionRoomId);
    }
    return rooms;
}

/** The current admins (PL ≥ 100 in the space) among the joined members, sorted by name. */
export function communityAdmins(space: Room): { userId: string; name: string }[] {
    return space
        .getJoinedMembers()
        .filter((m) => m.powerLevel >= PSST_COMMUNITY_ADMIN_LEVEL)
        .map((m) => ({ userId: m.userId, name: m.name || m.userId }))
        .sort((a, b) => a.name.localeCompare(b.name));
}

export interface PsstBulkResult {
    done: string[];
    failed: string[];
}

/**
 * Make a member an admin (PL 100) or remove them as admin (PL 0) in the space and in every community room where the
 * actor's own power allows it.
 */
export async function setCommunityAdmin(
    client: MatrixClient,
    space: Room,
    userId: string,
    admin: boolean,
): Promise<PsstBulkResult> {
    const me = client.getSafeUserId();
    const level = admin ? PSST_COMMUNITY_ADMIN_LEVEL : 0;
    const infos: PsstRoomPowerInfo[] = communityRooms(client, space).map((room) => ({
        roomId: room.roomId,
        mayChangePowerLevels: room.currentState.maySendStateEvent(EventType.RoomPowerLevels, me),
        myLevel: levelOf(room, me),
        targetLevel: levelOf(room, userId),
        joined: room.getMyMembership() === KnownMembership.Join,
    }));
    const plan = powerLevelPlan(infos, level, userId === me);
    const done: string[] = [];
    const failed = [...plan.denied];
    // the space last when demoting myself, so I keep the power to change the children
    const order = userId === me && !admin ? [...plan.apply].reverse() : plan.apply;
    for (const roomId of order) {
        try {
            await client.setPowerLevel(roomId, userId, level);
            done.push(roomId);
        } catch (e) {
            logger.warn("psst: changing the power level failed", roomId, e);
            failed.push(roomId);
        }
    }
    return { done, failed };
}

/**
 * "Remove from community": kick (with the reason) from every community room where the member is joined, invited or
 * knocking and the actor can kick, then from the space. Returns the rooms where it failed (no permission).
 */
export async function removeFromCommunity(
    client: MatrixClient,
    space: Room,
    userId: string,
    reason: string,
): Promise<PsstBulkResult> {
    const me = client.getSafeUserId();
    const children: PsstKickInfo[] = communityRooms(client, space)
        .filter((room) => room.roomId !== space.roomId && room.getMyMembership() === KnownMembership.Join)
        .map((room) => {
            const target = room.getMember(userId);
            const mine = levelOf(room, me);
            return {
                roomId: room.roomId,
                membership: target?.membership,
                canKick: room.currentState.hasSufficientPowerLevelFor("kick", mine) && mine > levelOf(room, userId),
            };
        });
    const plan = removalPlan(children);
    const done: string[] = [];
    const failed = [...plan.failed];
    for (const roomId of [...plan.kick, space.roomId]) {
        try {
            await client.kick(roomId, userId, reason);
            done.push(roomId);
        } catch (e) {
            logger.warn("psst: removing from a community room failed", roomId, e);
            failed.push(roomId);
        }
    }
    return { done, failed };
}

/** Joins the announcements channel of a community (restricted to the space, so it works once the space is joined). */
export async function joinAnnouncements(client: MatrixClient, space: Room): Promise<Room | null> {
    const id = announcementsRoomIdOf(space);
    if (!id) return null;
    const existing = client.getRoom(id);
    if (existing?.getMyMembership() === KnownMembership.Join) return existing;
    return client.joinRoom(id, { viaServers: via(client) });
}

/** The name of a room for result lists. */
export function roomLabel(client: MatrixClient, roomId: string): string {
    return client.getRoom(roomId)?.name ?? roomId;
}
