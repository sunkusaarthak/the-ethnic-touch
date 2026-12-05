package service

import (
	"errors"
	"ethnictouch/internal/models"
	"ethnictouch/internal/repository"
	"fmt"
	"slices"
	"time"
)

type ProductService interface {
	GetProducts(filters map[string]string) ([]models.Product, map[string]interface{}, error)
	GetProductByID(id string) (*models.Product, error)
	CreateProduct(p *models.Product) error
	UpdateProduct(p *models.Product) error
	DeleteProduct(id string) error
	GetReviews(productID string) ([]models.ProductReview, error)
	CreateReview(rev *models.ProductReview) error
}

type productService struct {
	repo repository.ProductRepository
}

func NewProductService(repo repository.ProductRepository) ProductService {
	return &productService{repo: repo}
}

func (s *productService) GetProducts(filters map[string]string) ([]models.Product, map[string]interface{}, error) {
	return s.repo.GetProducts(filters)
}

func (s *productService) GetProductByID(id string) (*models.Product, error) {
	return s.repo.GetProductByID(id)
}

func (s *productService) CreateProduct(p *models.Product) error {
	if err := validateProductFit(p); err != nil {
		return err
	}
	// Business logic
	uniqueSuffix := fmt.Sprint(time.Now().UnixNano() % 100000)
	prefix := "p_prod"
	if len(p.Name) >= 2 {
		prefix = "p_" + p.Name[:2]
	}
	p.ID = prefix + "_" + uniqueSuffix

	now := time.Now().UTC().Format(time.RFC3339)
	p.CreatedAt = now

	return s.repo.CreateProduct(p)
}

func (s *productService) UpdateProduct(p *models.Product) error {
	if err := validateProductFit(p); err != nil {
		return err
	}
	if p.ID == "" {
		return errors.New("product ID is required for update")
	}
	return s.repo.UpdateProduct(p)
}

func (s *productService) DeleteProduct(id string) error {
	if id == "" {
		return errors.New("product ID is required for deletion")
	}
	return s.repo.DeleteProduct(id)
}

func (s *productService) GetReviews(productID string) ([]models.ProductReview, error) {
	return s.repo.GetReviews(productID)
}

func (s *productService) CreateReview(rev *models.ProductReview) error {
	if rev.Rating < 1 || rev.Rating > 5 {
		return fmt.Errorf("invalid rating: must be between 1 and 5")
	}
	rev.CreatedAt = time.Now().Format(time.RFC3339)
	return s.repo.CreateReview(rev)
}

func validateProductFit(product *models.Product) error {
	fit := product.Fit
	if fit == nil {
		return nil
	}
	if len(fit.Notes) > 800 || len(fit.Opacity) > 100 || (fit.ModelHeightCM != 0 && (fit.ModelHeightCM < 100 || fit.ModelHeightCM > 230)) ||
		(fit.ModelSize != "" && !slices.Contains(product.Sizes, fit.ModelSize)) {
		return fmt.Errorf("invalid fit notes or model details")
	}
	for size, measurements := range fit.Measurements {
		if !slices.Contains(product.Sizes, size) || measurements.BustCM < 0 || measurements.BustCM > 300 ||
			measurements.HipCM < 0 || measurements.HipCM > 300 || measurements.LengthCM < 0 || measurements.LengthCM > 250 {
			return fmt.Errorf("invalid garment measurements for size %s", size)
		}
	}
	return nil
}
