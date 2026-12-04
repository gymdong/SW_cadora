# 서버 개발 환경

Java 26, Gradle Wrapper, Spring Boot 4.2.0, MySQL 8.4, Spring Data JPA, Flyway를 사용한다. VM 배포 방법은 `deploy/vm/README.md`를 따른다.

## 실행

저장소 루트에서 환경변수 `DB_PASSWORD`와 `MYSQL_ROOT_PASSWORD`에 서로 다른 개발용 비밀번호를 설정한 뒤 `docker compose up --build`를 실행한다. 서버는 로컬 `127.0.0.1:4000`에 노출되고 DB 데이터는 Docker 볼륨에 유지된다. 비밀번호는 저장소에 커밋하지 않는다. 기존 볼륨의 MySQL 비밀번호는 환경변수만 바꿔도 갱신되지 않는다.

서버를 직접 실행하려면 Java 26과 실행 중인 MySQL 8.4가 필요하다. `DB_URL`, `DB_USERNAME`, `DB_PASSWORD`를 설정하고 `apps/server`에서 `./gradlew bootRun`을 실행한다. Windows에서는 `gradlew.bat`을 사용한다. URL의 시간대 설정은 UTC를 유지해야 한다.

## 검증

- `./gradlew test`는 DB 없이 설정 테스트를 실행한다.
- MySQL 연결 및 Flyway 마이그레이션 검증은 `CADORA_MYSQL_TEST=true`와 DB 연결 환경변수를 설정한 뒤 `./gradlew test`로 실행한다. CI는 MySQL 8.4에서 이 검증을 수행한다.
- DB 스키마는 `src/main/resources/db/migration`의 Flyway SQL로 관리하며 Hibernate는 스키마를 자동 생성하거나 변경하지 않는다. 초기 마이그레이션은 기반 기록만 만들며 도메인 테이블은 기능 작업에서 추가한다.
