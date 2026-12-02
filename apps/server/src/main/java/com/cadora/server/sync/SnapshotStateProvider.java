package com.cadora.server.sync;

import tools.jackson.databind.JsonNode;

/** Supplies complete config, members, activeRuns and recipient alerts inside the caller transaction.
 * No production implementation is registered until run and alert persistence is available. */
public interface SnapshotStateProvider {
    JsonNode read(String workspaceId, String recipientId);
}
