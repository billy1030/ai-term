import React, { useState } from "react";
import { Check, GraduationCap, Loader2, X } from "lucide-react";
import { SkillProposal, apiFetch } from "../api";

interface LearnSkillModalProps {
  sessionId: string;
  workspace: string;
  selectedProvider: string;
  selectedModel: string;
  onClose: () => void;
}

export const LearnSkillModal: React.FC<LearnSkillModalProps> = ({
  sessionId,
  workspace,
  selectedProvider,
  selectedModel,
  onClose,
}) => {
  const [hint, setHint] = useState("");
  const [loading, setLoading] = useState(false);
  const [summary, setSummary] = useState<string | null>(null);
  const [proposals, setProposals] = useState<SkillProposal[]>([]);
  const [editedContent, setEditedContent] = useState<Record<string, string>>({});
  const [chosenScope, setChosenScope] = useState<Record<string, "workspace" | "global">>({});
  const [resolved, setResolved] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const analyze = async () => {
    setLoading(true);
    setError(null);
    setSummary(null);
    setProposals([]);
    try {
      const res = await apiFetch<{
        has_value: boolean;
        summary: string;
        proposals: SkillProposal[];
      }>(`/api/sessions/${sessionId}/learn-skill`, {
        method: "POST",
        body: JSON.stringify({
          workspace,
          user_hint: hint.trim() || null,
          provider: selectedProvider || null,
          model: selectedModel || null,
        }),
      });
      setSummary(res.summary);
      setProposals(res.proposals || []);
      const contentMap: Record<string, string> = {};
      const scopeMap: Record<string, "workspace" | "global"> = {};
      for (const p of res.proposals || []) {
        contentMap[p.id] = p.content;
        scopeMap[p.id] = p.recommended_scope;
      }
      setEditedContent(contentMap);
      setChosenScope(scopeMap);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const decide = async (p: SkillProposal, decision: "accepted" | "rejected") => {
    try {
      const scope = chosenScope[p.id] || p.recommended_scope;
      await apiFetch(`/api/workspaces/${encodeURIComponent(workspace)}/learn-skill/decision`, {
        method: "POST",
        body: JSON.stringify({
          id: p.id,
          kind: p.kind,
          name: p.name,
          title: p.title,
          scope,
          decision,
          content: editedContent[p.id] ?? p.content,
        }),
      });
      setResolved((prev) => ({
        ...prev,
        [p.id]: decision === "accepted" ? `Saved to ${scope}` : "Rejected",
      }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ width: 700, maxHeight: "86vh", overflow: "hidden" }}
        onClick={(e) => e.stopPropagation()}
      >
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <GraduationCap size={17} color="var(--accent)" />
            <h3 style={{ margin: 0, fontSize: 15 }}>Learn Skill from Session</h3>
            <span style={{ fontSize: 11, color: "var(--text-2)" }}>({workspace})</span>
          </div>
          <button className="icon-btn" onClick={onClose}>
            <X size={16} />
          </button>
        </div>

        <div style={{ display: "flex", gap: 8 }}>
          <input
            style={{ flex: 1 }}
            placeholder="Optional focus hint (e.g. 'Save our Ruckus VLAN audit workflow')"
            value={hint}
            onChange={(e) => setHint(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !loading) analyze();
            }}
          />
          <button className="btn-primary" disabled={loading} onClick={analyze}>
            {loading ? (
              <>
                <Loader2 size={13} /> Analyzing...
              </>
            ) : (
              "Analyze Session"
            )}
          </button>
        </div>

        {error && <div style={{ color: "#f87171", fontSize: 12 }}>{error}</div>}
        {summary && (
          <div
            style={{
              padding: "8px 10px",
              borderRadius: 6,
              background: "var(--bg-2)",
              border: "1px solid var(--border)",
              fontSize: 12.5,
            }}
          >
            {summary}
          </div>
        )}

        <div style={{ overflowY: "auto", flex: 1, display: "flex", flexDirection: "column", gap: 10 }}>
          {proposals.map((p) => (
            <div key={p.id} className="proposal-card" style={{ marginTop: 0 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
                <div>
                  <strong>{p.title}</strong>{" "}
                  <span style={{ fontSize: 11, color: "var(--accent)" }}>
                    [{p.kind === "rule" ? "RULE" : p.kind === "update_skill" ? "UPDATE SKILL" : "NEW SKILL"}]
                  </span>
                </div>
                <select
                  value={chosenScope[p.id] || p.recommended_scope}
                  disabled={Boolean(resolved[p.id])}
                  onChange={(e) =>
                    setChosenScope((prev) => ({
                      ...prev,
                      [p.id]: e.target.value as "workspace" | "global",
                    }))
                  }
                >
                  {workspace !== "global" && <option value="workspace">Workspace ({workspace})</option>}
                  <option value="global">Global (All Workspaces)</option>
                </select>
              </div>

              {p.rationale && (
                <div style={{ fontSize: 11.5, color: "var(--text-2)" }}>{p.rationale}</div>
              )}

              <textarea
                rows={9}
                className="proposal-cmd-input"
                disabled={Boolean(resolved[p.id])}
                value={editedContent[p.id] ?? p.content}
                onChange={(e) =>
                  setEditedContent((prev) => ({ ...prev, [p.id]: e.target.value }))
                }
              />

              <div style={{ display: "flex", justifyContent: "flex-end", gap: 8, alignItems: "center" }}>
                {resolved[p.id] ? (
                  <span style={{ fontSize: 12, color: "var(--green)", display: "inline-flex", alignItems: "center", gap: 5 }}>
                    <Check size={13} /> {resolved[p.id]}
                  </span>
                ) : (
                  <>
                    <button
                      className="btn-secondary"
                      style={{ color: "#f87171" }}
                      onClick={() => decide(p, "rejected")}
                    >
                      Reject
                    </button>
                    <button className="btn-primary" onClick={() => decide(p, "accepted")}>
                      <Check size={13} /> Accept &amp; Save
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
