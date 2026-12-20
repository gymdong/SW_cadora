package com.cadora.server.sync;

import java.util.Map;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

@RestController
@ConditionalOnProperty(name="cadora.sync.experimental-socket",havingValue="true")
public class SnapshotController {
    private final ExperimentalSocket socket;
    public SnapshotController(ExperimentalSocket socket) { this.socket=socket; }
    @GetMapping("/v1/workspaces/{workspace}/sync/snapshot")
    ResponseEntity<?> snapshot(@PathVariable String workspace,
            @RequestHeader(value="Authorization",required=false) String authorization,
            @RequestHeader(value="X-Cadora-Snapshot-Token",required=false) String token) {
        try { return ResponseEntity.ok(socket.readSnapshot(workspace,authorization,token)); }
        catch(ExperimentalSocket.SnapshotFailure e) { return ResponseEntity.status(e.status).body(Map.of("error",Map.of("code",e.code,"message",e.code))); }
    }
}
