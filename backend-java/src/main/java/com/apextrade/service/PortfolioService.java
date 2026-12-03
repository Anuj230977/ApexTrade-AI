package com.apextrade.service;

import com.apextrade.entity.Position;
import com.apextrade.entity.Portfolio;
import com.apextrade.entity.Wallet;
import com.apextrade.exception.ApiException;
import com.apextrade.repository.PortfolioRepository;
import com.apextrade.repository.PositionRepository;
import com.apextrade.repository.WalletRepository;
import com.apextrade.validation.TradeRules;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.web.client.RestClientException;
import org.springframework.web.client.RestTemplate;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.*;

@Service
public class PortfolioService {

    @Autowired private PortfolioRepository portfolioRepository;
    @Autowired private PositionRepository positionRepository;
    @Autowired private WalletRepository walletRepository;
    @Autowired private RestTemplate restTemplate;

    @Value("${python.service.url}")
    private String pythonServiceUrl;

    private BigDecimal fetchPrice(String symbol) {
        String url = pythonServiceUrl + "/price/" + symbol;
        try {
            Map<?, ?> response = restTemplate.getForObject(url, Map.class);
            if (response == null) {
                throw new ApiException(503, "UPSTREAM_INVALID_PRICE", "Market price is unavailable");
            }
            return TradeRules.validatePrice(response.get("price"));
        } catch (RestClientException e) {
            throw new ApiException(503, "UPSTREAM_UNAVAILABLE", "Market price service is unavailable");
        }
    }

    public Map<String, Object> getPortfolio(UUID userId) {
        Portfolio portfolio = portfolioRepository.findByUserId(userId)
                .orElseThrow(() -> new RuntimeException("Portfolio not found"));

        Wallet wallet = walletRepository.findByUserId(userId)
                .orElseThrow(() -> new RuntimeException("Wallet not found"));

        List<Position> positions = positionRepository.findByPortfolioId(portfolio.getId());

        BigDecimal totalMarketValue = BigDecimal.ZERO;
        List<Map<String, Object>> positionData = new ArrayList<>();

        for (Position pos : positions) {
            if (pos.getQuantity().compareTo(BigDecimal.ZERO) == 0) continue;

            BigDecimal currentPrice = fetchPrice(pos.getSymbol());
            BigDecimal marketValue = currentPrice.multiply(pos.getQuantity())
                    .setScale(2, RoundingMode.HALF_UP);
            BigDecimal unrealizedPnL = currentPrice.subtract(pos.getAverageCost())
                    .multiply(pos.getQuantity())
                    .setScale(2, RoundingMode.HALF_UP);

            totalMarketValue = totalMarketValue.add(marketValue);

            positionData.add(Map.of(
                "symbol", pos.getSymbol(),
                "quantity", pos.getQuantity(),
                "averageCost", pos.getAverageCost(),
                "currentPrice", currentPrice,
                "marketValue", marketValue,
                "unrealizedPnL", unrealizedPnL
            ));
        }

        BigDecimal totalValue = totalMarketValue.add(wallet.getCashBalance())
                .setScale(2, RoundingMode.HALF_UP);
        BigDecimal startingValue = new BigDecimal("10000.00");
        BigDecimal totalReturnPercent = totalValue.subtract(startingValue)
                .divide(startingValue, 4, RoundingMode.HALF_UP)
                .multiply(new BigDecimal("100"))
                .setScale(2, RoundingMode.HALF_UP);

        return Map.of(
            "positions", positionData,
            "cashBalance", wallet.getCashBalance(),
            "totalValue", totalValue,
            "totalReturnPercent", totalReturnPercent
        );
    }
}