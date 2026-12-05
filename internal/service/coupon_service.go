package service

import (
	"errors"
	"strings"
	"time"

	"ethnictouch/internal/models"
	"ethnictouch/internal/repository"
)

type CouponService interface {
	ValidateCoupon(code string, subtotal float64, items []models.CartItemInfo, userID string) (*models.Coupon, float64, error)
	GetAllCoupons() ([]models.Coupon, error)
	CreateCoupon(c *models.Coupon) error
	DeleteCoupon(code string) error
	GetGiftTiers() ([]models.GiftTier, error)
	SaveGiftTiers(tiers []models.GiftTier) error
}

type couponService struct {
	repo repository.CouponRepository
}

func NewCouponService(repo repository.CouponRepository) CouponService {
	return &couponService{repo: repo}
}

func (s *couponService) ValidateCoupon(code string, subtotal float64, items []models.CartItemInfo, userID string) (*models.Coupon, float64, error) {
	code = strings.ToUpper(strings.TrimSpace(code))
	if code == "" {
		return nil, 0, errors.New("invalid or expired coupon code")
	}

	c, err := s.repo.GetByCode(code)
	if err != nil {
		return nil, 0, errors.New("invalid or expired coupon code")
	}

	if err := CouponAvailability(c, time.Now()); err != nil {
		return nil, 0, err
	}

	if c.UserID != "" && c.UserID != userID {
		return nil, 0, errors.New("invalid or expired coupon code")
	}

	if subtotal < c.MinOrder {
		return nil, 0, errors.New("minimum order amount not met for this coupon")
	}

	var discountAmt float64
	if c.Type == "fixed" {
		discountAmt = c.Value
	} else if c.Type == "percentage" {
		if c.Value == 100.0 && len(code) >= 15 && code[:15] == "SPIN-FREEKURTHI" {
			// Find the cheapest item in the cart to make free
			minPrice := -1.0
			for _, item := range items {
				if minPrice == -1.0 || item.Price < minPrice {
					minPrice = item.Price
				}
			}
			if minPrice > 0 {
				discountAmt = minPrice
			} else {
				discountAmt = 0
			}
		} else if len(code) >= 11 && code[:11] == "SPIN-KURTHI" {
			// Apply percentage discount only to the cheapest item in the cart
			minPrice := -1.0
			for _, item := range items {
				if minPrice == -1.0 || item.Price < minPrice {
					minPrice = item.Price
				}
			}
			if minPrice > 0 {
				discountAmt = (minPrice * c.Value) / 100.0
			} else {
				discountAmt = 0
			}
		} else {
			discountAmt = (subtotal * c.Value) / 100.0
		}
	}

	if discountAmt > subtotal {
		discountAmt = subtotal
	}

	return c, discountAmt, nil
}

func CouponAvailability(c *models.Coupon, now time.Time) error {
	if c.ExpiryDate != "" {
		expiry, err := time.Parse(time.RFC3339, c.ExpiryDate)
		if err != nil {
			// fallback format
			expiry, err = time.Parse("2006-01-02", c.ExpiryDate)
		}
		if err != nil || !now.Before(expiry) {
			return errors.New("invalid or expired coupon code")
		}
	}

	if c.UsageLimit > 0 && c.UsedCount >= c.UsageLimit {
		return errors.New("coupon usage limit has been reached")
	}

	return nil
}

func (s *couponService) GetAllCoupons() ([]models.Coupon, error) {
	return s.repo.GetAllCoupons()
}

func (s *couponService) CreateCoupon(c *models.Coupon) error {
	return s.repo.CreateCoupon(c)
}

func (s *couponService) DeleteCoupon(code string) error {
	return s.repo.DeleteCoupon(code)
}

func (s *couponService) GetGiftTiers() ([]models.GiftTier, error) {
	return s.repo.GetGiftTiers()
}

func (s *couponService) SaveGiftTiers(tiers []models.GiftTier) error {
	return s.repo.SaveGiftTiers(tiers)
}
