-- 환경 지정 단위를 컬렉션 바로 아래 폴더에서 컬렉션으로 옮깁니다. 폴더에 남은 지정은 더 이상 쓰지 않으므로 비웁니다.
UPDATE workspace_items SET environment_id = NULL WHERE kind <> 'collection';

PRAGMA user_version = 7;
