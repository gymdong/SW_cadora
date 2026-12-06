package com.cadora.server;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.scheduling.annotation.EnableScheduling;

@SpringBootApplication
@EnableScheduling
public class CadoraServerApplication {
    public static void main(String[] args) {
        SpringApplication.run(CadoraServerApplication.class, args);
    }
}
