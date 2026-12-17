import { useId, useState, type FormEvent } from "react";
import { Dropdown } from "./Dropdown";
import { AddButton } from "./IconButton";
import { usePreferences, type Environment, type Variable } from "./preferences";
import { WorkspaceDialog } from "./WorkspaceDialog";

type Preferences = ReturnType<typeof usePreferences>;

export function EnvironmentDialog({ preferences, onDismiss }: { preferences: Preferences; onDismiss: () => void }) {
  const { settings, busy, error, sync } = preferences;
  const [selection, setSelection] = useState(settings.activeEnvironmentId);
  const [newName, setNewName] = useState("");
  const [helpOpen, setHelpOpen] = useState(false);
  const helpId = useId();
  const environment = settings.environments.find(({ id }) => id === selection) ?? settings.environments[0];

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !newName.trim()) return;
    const next = await sync({ kind: "createEnvironment", name: newName });
    if (next) {
      setSelection(next.environments[next.environments.length - 1]?.id ?? null);
      setNewName("");
    }
  }

  return (
    <WorkspaceDialog
      title="환경 관리" wide busy={busy} onDismiss={onDismiss}
      headingAction={
        <button
          className="button secondary-button"
          type="button"
          aria-expanded={helpOpen}
          aria-controls={helpId}
          onClick={() => setHelpOpen((open) => !open)}
        >
          도움말
        </button>
      }
    >
      <div className="preferences-body">
        <section id={helpId} className="environment-help" hidden={!helpOpen} aria-labelledby={helpId + "-title"}>
          <h3 id={helpId + "-title"}>API 요청에 환경 변수 사용하기</h3>
          <p>
            환경에 등록한 값은 URL, 쿼리 값, 헤더 값, 본문, 인증 설정에서 <code>{"{{변수명}}"}</code>으로 참조할 수 있습니다.
            전송할 때 앱 상단에서 선택한 <strong>활성 환경</strong>의 값이 적용됩니다. 요청을 저장하면 편집기에 변수 참조가 남습니다.
          </p>
          <h4>공휴일 API 서비스키 예시</h4>
          <ol>
            <li>이 화면에서 <strong>공공데이터</strong> 환경을 추가합니다.</li>
            <li><strong>환경 변수</strong> 오른쪽의 <strong>+</strong>(변수 추가) 버튼을 눌러 이름을 <code>serviceKey</code>로 입력하고 <strong>비밀 변수</strong>를 선택합니다. 공공데이터포털의 디코딩 키를 값으로 저장합니다.</li>
            <li>환경 관리를 닫고, 앱 상단의 <strong>활성 환경</strong>에서 <strong>공공데이터</strong>를 선택합니다.</li>
            <li>요청의 <strong>쿼리</strong> 탭에서 이름이 <code>serviceKey</code>인 행의 값을 <code>{"{{serviceKey}}"}</code>로 바꾼 뒤 <strong>전송</strong>을 누릅니다. 앱이 키를 URL에 맞게 인코딩합니다.</li>
          </ol>
          <p>개발·운영 환경에 각각 <code>baseUrl</code>을 등록하면 <code>{"{{baseUrl}}/users"}</code> 요청을 활성 환경만 바꿔 실행할 수 있습니다.</p>
        </section>
        <form className="settings-row" onSubmit={add}>
          <label>새 환경 이름<input value={newName} onChange={(event) => setNewName(event.target.value)} required /></label>
          <button className="button secondary-button" type="submit" disabled={busy}>환경 추가</button>
        </form>
        {environment && (
          <>
            <div className="dropdown-field environment-group">
              <span>편집할 환경</span>
              <Dropdown
                label="편집할 환경"
                value={environment.id}
                options={settings.environments.map(({ id, name }) => ({ value: id, label: name }))}
                onChange={setSelection}
              />
            </div>
            <EnvironmentEditor key={environment.id} environment={environment} preferences={preferences} />
          </>
        )}
        {settings.cleanupPending && (
          <p className="body-note" role="status">
            이전 비밀값을 정리하지 못했습니다. 운영체제의 자격 증명 저장소 접근을 확인한 뒤 {' '}
            <button className="button subtle-button" type="button" disabled={busy} onClick={() => { void sync(); }}>정리 재시도</button>
          </p>
        )}
        {error && <p className="danger-text" role="alert">{error}</p>}
        <div className="dialog-actions"><button className="button subtle-button" type="button" disabled={busy} onClick={onDismiss}>닫기</button></div>
      </div>
    </WorkspaceDialog>
  );
}

function EnvironmentEditor({ environment, preferences }: { environment: Environment; preferences: Preferences }) {
  const { busy, sync } = preferences;
  const [name, setName] = useState(environment.name);
  const [editing, setEditing] = useState<Variable | "new" | null>(null);
  const [deletion, setDeletion] = useState<Variable | "environment" | null>(null);

  async function remove() {
    if (!deletion || busy) return;
    const next = await sync(deletion === "environment"
      ? { kind: "deleteEnvironment", id: environment.id }
      : { kind: "deleteVariable", envId: environment.id, name: deletion.name });
    if (next) setDeletion(null);
  }

  return (
    <>
      <form className="settings-row environment-group" onSubmit={async (event) => {
        event.preventDefault();
        const next = await sync({ kind: "renameEnvironment", id: environment.id, name });
        if (next) setName(next.environments.find(({ id }) => id === environment.id)?.name ?? name);
      }}>
        <label>환경 이름<input required value={name} onChange={(event) => setName(event.target.value)} /></label>
        <button className="button subtle-button" type="submit" disabled={busy || name.trim() === environment.name}>이름 저장</button>
        <button className="button subtle-button danger-text" type="button" disabled={busy} onClick={() => { setEditing(null); setDeletion("environment"); }}>환경 삭제</button>
      </form>
      <div className="field-toolbar environment-variables-heading">
        <strong>환경 변수</strong>
        <AddButton label="변수 추가" disabled={busy} onClick={() => { setDeletion(null); setEditing("new"); }} />
      </div>
      {environment.variables.length === 0 && <p className="muted">등록된 변수가 없습니다.</p>}
      {environment.variables.length > 0 && (
        <ul className="settings-list">
          {environment.variables.map((item) => (
            <li key={item.name}>
              <div><code>{item.name}</code> <span>{item.unset ? "비밀값 미설정" : item.secret ? "비밀 변수" : item.value === "" ? "(빈 값)" : item.value}</span></div>
              <button className="button subtle-button" type="button" disabled={busy} aria-label={item.name + " 편집"} onClick={() => { setDeletion(null); setEditing(item); }}>편집</button>
              <button className="button subtle-button danger-text" type="button" disabled={busy} aria-label={item.name + " 삭제"} onClick={() => { setEditing(null); setDeletion(item); }}>삭제</button>
            </li>
          ))}
        </ul>
      )}
      {editing && (
        <VariableEditor
          key={editing === "new" ? ":" : editing.name}
          original={editing === "new" ? null : editing}
          environmentId={environment.id}
          preferences={preferences}
          onDone={() => setEditing(null)}
        />
      )}
      {deletion && (
        <div className="settings-confirm">
          <p>{deletion === "environment" ? "이 환경과 환경 변수 전체를 삭제하시겠습니까?" : "‘" + deletion.name + "’ 변수를 삭제하시겠습니까?"}</p>
          <button className="button subtle-button" type="button" disabled={busy} onClick={() => setDeletion(null)}>취소</button>
          <button className="button danger-button" type="button" disabled={busy} onClick={() => { void remove(); }}>삭제 확인</button>
        </div>
      )}
    </>
  );
}

function VariableEditor({ original, environmentId, preferences, onDone }: {
  original: Variable | null;
  environmentId: number;
  preferences: Preferences;
  onDone: () => void;
}) {
  const { busy, sync } = preferences;
  const [name, setName] = useState(original?.name ?? "");
  const [secret, setSecret] = useState(original?.secret ?? false);
  const [value, setValue] = useState(original?.value ?? "");
  const [replace, setReplace] = useState(false);
  const keep = !original?.unset && original?.secret === true && secret && !replace;

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const next = await sync({
      kind: "saveVariable", envId: environmentId, originalName: original?.name ?? null,
      name: name.trim(), secret, value: keep ? null : value,
    });
    if (next) onDone();
  }

  return (
    <form className="variable-editor" onSubmit={save}>
      <label>변수 이름<input required value={name} onChange={(event) => setName(event.target.value)} autoComplete="off" spellCheck={false} /></label>
      {original && original.name !== name.trim() && <p className="muted">이 변수를 사용 중인 요청의 참조 이름도 바꿔 주세요.</p>}
      <label className="checkbox-label">
        <input type="checkbox" checked={secret} onChange={(event) => { setSecret(event.target.checked); setValue(""); }} />
        비밀 변수
      </label>
      {original?.secret && !original.unset && secret && (
        <label className="checkbox-label"><input type="checkbox" checked={replace} onChange={(event) => setReplace(event.target.checked)} />비밀값 변경</label>
      )}
      {!keep && (
        <label>
          {secret ? "비밀값" : "변수 값"}
          <input type={secret ? "password" : "text"} value={value} onChange={(event) => setValue(event.target.value)} autoComplete="off" spellCheck={false} />
        </label>
      )}
      <div className="dialog-actions">
        <button className="button subtle-button" type="button" disabled={busy} onClick={onDone}>취소</button>
        <button className="button secondary-button" type="submit" disabled={busy}>변수 저장</button>
      </div>
    </form>
  );
}
