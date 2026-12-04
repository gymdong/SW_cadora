FROM eclipse-temurin:26-jdk AS build
WORKDIR /app
COPY gradlew settings.gradle build.gradle ./
COPY gradle ./gradle
RUN chmod +x gradlew
COPY src ./src
RUN ./gradlew --no-daemon bootJar

FROM eclipse-temurin:26-jre
WORKDIR /app
RUN groupadd --system cadora && useradd --system --gid cadora cadora
COPY --from=build --chown=cadora:cadora /app/build/libs/*.jar app.jar
USER cadora
EXPOSE 4000
# 메모리가 바닥나면 반쯤 살아 있는 상태로 두지 않고 종료한다(compose restart 정책이 다시 띄운다).
ENTRYPOINT ["java", "-XX:+ExitOnOutOfMemoryError", "-XX:MaxRAMPercentage=70", "-jar", "/app/app.jar"]
