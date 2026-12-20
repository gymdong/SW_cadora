package com.cadora.server.sync;

/** Connection-aware presence must be implemented before the production snapshot provider is enabled. */
public interface PresenceSource {
    boolean online(String workspaceId,String userId);
}
