import { Dropdown } from "./Dropdown";
import type { AuthConfig } from "./http";

const emptyAuth: { [Kind in AuthConfig["kind"]]: Extract<AuthConfig, { kind: Kind }> } = {
  none: { kind: "none" },
  basic: { kind: "basic", username: "", password: "" },
  bearer: { kind: "bearer", token: "" },
  apiKey: { kind: "apiKey", location: "header", name: "", value: "" },
};

export function AuthEditor({ value, onChange, invalid }: {
  value: AuthConfig;
  onChange: (value: AuthConfig) => void;
  invalid: boolean;
}) {
  return (
    <div className="auth-editor" role="group" aria-label="요청 인증">
      <div className="dropdown-field">
        <span>인증 방식</span>
        <Dropdown
          label="인증 방식"
          value={value.kind}
          options={[
            { value: "none", label: "인증 없음" },
            { value: "basic", label: "Basic" },
            { value: "bearer", label: "Bearer" },
            { value: "apiKey", label: "API Key" },
          ]}
          onChange={(kind) => onChange(emptyAuth[kind])}
        />
      </div>
      {value.kind === "basic" && (
        <>
          <label>사용자 이름<input value={value.username} autoComplete="off" onChange={(event) => onChange({ ...value, username: event.target.value })} /></label>
          <label>Basic 비밀번호<SecretInput value={value.password} invalid={invalid} onChange={(password) => onChange({ ...value, password })} /></label>
        </>
      )}
      {value.kind === "bearer" && (
        <label>Bearer 토큰<SecretInput value={value.token} invalid={invalid} onChange={(token) => onChange({ ...value, token })} /></label>
      )}
      {value.kind === "apiKey" && (
        <>
          <div className="dropdown-field">
            <span>API Key 위치</span>
            <Dropdown
              label="API Key 위치"
              value={value.location}
              options={[
                { value: "header", label: "요청 헤더" },
                { value: "query", label: "쿼리" },
              ]}
              onChange={(location) => onChange({ ...value, location })}
            />
          </div>
          <label>API Key 이름<input value={value.name} autoComplete="off" onChange={(event) => onChange({ ...value, name: event.target.value })} /></label>
          <label>API Key 값<SecretInput value={value.value} invalid={invalid} onChange={(key) => onChange({ ...value, value: key })} /></label>
        </>
      )}
      {value.kind !== "none" && <p className="muted">인증값을 저장하려면 환경의 비밀 변수 {'{{name}}'}를 사용하세요.</p>}
      <p className="muted">본문과 쿼리의 민감값도 비밀 변수로 참조할 수 있습니다.</p>
    </div>
  );
}

function SecretInput({ value, onChange, invalid }: {
  value: string;
  onChange: (value: string) => void;
  invalid: boolean;
}) {
  const reference = /^\{\{[a-zA-Z0-9_.-]+\}\}$/.test(value);
  return (
    <input
      type={reference ? "text" : "password"}
      autoComplete="off"
      spellCheck={false}
      aria-invalid={invalid}
      aria-describedby={invalid ? "request-error" : undefined}
      placeholder="{{secretName}}"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}
