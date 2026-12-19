package com.apextrade.controller;

import com.apextrade.exception.ApiException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.client.ResourceAccessException;
import org.springframework.web.client.RestClientResponseException;
import org.springframework.web.client.RestTemplate;

@RestController
@RequestMapping("/api/market")
public class MarketController {

    private final RestTemplate restTemplate;
    private final String pythonServiceUrl;
    private final ObjectMapper objectMapper = new ObjectMapper();

    public MarketController(RestTemplate restTemplate,
                            @Value("${python.service.url}") String pythonServiceUrl) {
        this.restTemplate = restTemplate;
        this.pythonServiceUrl = pythonServiceUrl;
    }

    @GetMapping("/price/{symbol}")
    public Object getPrice(@PathVariable String symbol) {
        return fetch(pythonServiceUrl + "/price/" + symbol, "MARKET_DATA_UNAVAILABLE");
    }

    @GetMapping("/history/{symbol}")
    public Object getHistory(@PathVariable String symbol,
                             @RequestParam(defaultValue = "1mo") String period,
                             @RequestParam(defaultValue = "1d") String interval) {
        String url = pythonServiceUrl + "/history/" + symbol + "?period=" + period + "&interval=" + interval;
        return fetch(url, "MARKET_DATA_UNAVAILABLE");
    }

    @GetMapping("/signal/{symbol}")
    public Object getSignal(@PathVariable String symbol) {
        return fetch(pythonServiceUrl + "/signal/" + symbol, "SIGNAL_GENERATION_FAILED");
    }

    /**
     * Proxy a request to the Python market service while preserving its
     * structured error contract instead of collapsing every failure into a
     * generic 500.
     */
    private Object fetch(String url, String fallbackCode) {
        try {
            return restTemplate.getForObject(url, Object.class);
        } catch (ResourceAccessException ex) {
            throw new ApiException(503, "MARKET_SERVICE_UNAVAILABLE",
                    "Market data service is unreachable");
        } catch (RestClientResponseException ex) {
            throw translateUpstreamError(ex, fallbackCode);
        }
    }

    private ApiException translateUpstreamError(RestClientResponseException ex, String fallbackCode) {
        int upstreamStatus = ex.getStatusCode().value();
        String code = fallbackCode;
        String message = "Market data service is unavailable";

        try {
            JsonNode root = objectMapper.readTree(ex.getResponseBodyAsString());
            JsonNode detail = root.path("detail");
            if (detail.isTextual()) {
                message = detail.asText();
            } else if (detail.isObject()) {
                if (detail.path("message").isTextual()) {
                    message = detail.path("message").asText();
                }
                if (detail.path("code").isTextual()) {
                    code = detail.path("code").asText();
                }
            }
        } catch (Exception ignored) {
            // Keep the generic safe message when the upstream body is not JSON.
        }

        int status;
        if (upstreamStatus == 504) {
            status = 504;
        } else if (upstreamStatus >= 400 && upstreamStatus < 500) {
            status = upstreamStatus;
        } else {
            status = 502;
        }

        return new ApiException(status, code, message);
    }
}
