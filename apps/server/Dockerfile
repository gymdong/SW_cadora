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
EXPOSE 8080
ENTRYPOINT ["java", "-jar", "/app/app.jar"]
