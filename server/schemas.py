"""Pydantic request/response models. Input is validated here (server-side)."""

import re

from typing import Optional

from pydantic import BaseModel, Field, field_validator

PHONE_RE = r"^\+?[0-9 ()-]{6,20}$"
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


class RegisterIn(BaseModel):
    first_name: str = Field(min_length=1, max_length=60)
    last_name: str = Field(min_length=1, max_length=60)
    username: str = Field(min_length=3, max_length=40)
    email: str = Field(min_length=3, max_length=120)
    password: str = Field(min_length=8, max_length=128)
    phone: str = Field(default="", max_length=30)

    @field_validator("username")
    @classmethod
    def _valid_username(cls, v: str) -> str:
        if any(ch in v for ch in " <>:\"'/\\|?*"):
            raise ValueError("username contains invalid characters")
        return v.strip()

    @field_validator("email")
    @classmethod
    def _valid_email(cls, v: str) -> str:
        if not EMAIL_RE.match(v):
            raise ValueError("invalid email address")
        return v.lower().strip()


class LoginIn(BaseModel):
    email_or_username: str = Field(min_length=1, max_length=120)
    password: str = Field(min_length=1, max_length=128)
    remember: bool = False


class GoogleAuthIn(BaseModel):
    credential: str = Field(min_length=20)


class VerifyOtpIn(BaseModel):
    email: str = Field(min_length=3, max_length=120)
    code: str = Field(min_length=6, max_length=6, pattern="^[0-9]{6}$")


class ResendOtpIn(BaseModel):
    email: str = Field(min_length=3, max_length=120)


class ForgotPasswordIn(BaseModel):
    email: str = Field(min_length=3, max_length=120)


class ResetPasswordIn(BaseModel):
    email: str = Field(min_length=3, max_length=120)
    code: str = Field(min_length=6, max_length=6, pattern="^[0-9]{6}$")
    new_password: str = Field(min_length=8, max_length=128)


class ProfileUpdateIn(BaseModel):
    first_name: Optional[str] = Field(default=None, max_length=60)
    last_name: Optional[str] = Field(default=None, max_length=60)
    phone: Optional[str] = Field(default=None, max_length=30)
    address: Optional[str] = Field(default=None, max_length=200)
    city: Optional[str] = Field(default=None, max_length=80)
    state: Optional[str] = Field(default=None, max_length=80)
    country: Optional[str] = Field(default=None, max_length=60)
    postal_code: Optional[str] = Field(default=None, max_length=20)
    # Stores a compressed data: URI (see customer-portal.js) — not a plain
    # URL, so it needs far more headroom than a typical short text field.
    profile_image: Optional[str] = Field(default=None, max_length=400000)
    current_mode: Optional[str] = Field(default=None)


class CartAddIn(BaseModel):
    product_id: str = Field(min_length=1)
    quantity: int = Field(default=1, ge=1, le=99)


class CartUpdateIn(BaseModel):
    quantity: int = Field(ge=0, le=99)


class CheckoutIn(BaseModel):
    shipping_recipient: str = Field(min_length=1, max_length=80)
    shipping_street: str = Field(min_length=3, max_length=200)
    shipping_city: str = Field(min_length=1, max_length=80)
    shipping_state: str = Field(max_length=80, default="")
    shipping_postal: str = Field(max_length=20, default="")
    shipping_phone: str = Field(default="", max_length=30)
    payment_method: str = Field(default="card", max_length=30)
    # Only used for online mobile-money payment (PAYMENT_PROVIDER=azampay).
    mobile_provider: Optional[str] = Field(default=None, max_length=20)
    mobile_number: Optional[str] = Field(default=None, max_length=30)
    save_address: bool = False
    dropoff_lat: Optional[float] = Field(default=None, ge=-90, le=90)
    dropoff_lng: Optional[float] = Field(default=None, ge=-180, le=180)

    @field_validator("shipping_phone")
    @classmethod
    def _phone_ok(cls, v: str) -> str:
        v = (v or "").strip()
        if v and len(v) < 6:
            raise ValueError("phone number too short")
        return v


class ProductIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    description: str = Field(default="", max_length=4000)
    category_id: str = Field(min_length=1)
    type: str = Field(default="product", pattern="^(product|service)$")
    price: float = Field(ge=0)
    discount_pct: int = Field(default=0, ge=0, le=90)
    pricing_type: str = Field(default="fixed", pattern="^(fixed|hourly)$")
    stock_quantity: int = Field(default=0, ge=0)
    unit: str = Field(default="", max_length=40)
    duration_minutes: int = Field(default=0, ge=0, le=1440)
    availability_days: list[str] = Field(default_factory=list)
    availability_slots: list[str] = Field(default_factory=list)
    images: list[str] = Field(default_factory=list, max_length=8)
    specs: dict = Field(default_factory=dict)
    status: str = Field(default="active", pattern="^(active|inactive)$")
    is_featured: bool = False


class BookingIn(BaseModel):
    product_id: str = Field(min_length=1)
    booking_date: str = Field(min_length=8, max_length=20)
    time_slot: str = Field(min_length=1, max_length=30)
    customer_phone: str = Field(default="", max_length=30)
    special_requirements: str = Field(default="", max_length=2000)
    payment_option: str = Field(default="pay_later", pattern="^(pay_now|pay_later)$")


class BookingPayIn(BaseModel):
    mobile_provider: Optional[str] = Field(default=None, max_length=20)
    mobile_number: Optional[str] = Field(default=None, max_length=30)


class BookingStatusIn(BaseModel):
    status: str = Field(pattern="^(confirmed|declined|cancelled)$")
    decline_reason: Optional[str] = Field(default=None, max_length=500)


class OrderStatusIn(BaseModel):
    status: str = Field(pattern="^(processing|shipped|delivered|cancelled)$")


class ReviewIn(BaseModel):
    rating: int = Field(ge=1, le=5)
    comment: str = Field(default="", max_length=2000)


class VendorApplicationIn(BaseModel):
    business_name: str = Field(min_length=2, max_length=120)
    business_description: str = Field(min_length=10, max_length=3000)
    business_address: str = Field(min_length=3, max_length=200)
    business_category: str = Field(max_length=80, default="")
    business_categories: Optional[list[str]] = Field(default=None)
    category_ids: Optional[list[str]] = Field(default=None)
    legal_permit: Optional[str] = Field(default=None, max_length=200)
    bank_name: Optional[str] = Field(default=None, max_length=80)
    bank_routing: Optional[str] = Field(default=None, max_length=60)
    bank_account: Optional[str] = Field(default=None, max_length=60)
    mobile_money_provider: Optional[str] = Field(default=None, max_length=40)
    mobile_money_number: Optional[str] = Field(default=None, max_length=30)
    hours_mon_fri: Optional[str] = Field(default=None, max_length=40)
    hours_sat: Optional[str] = Field(default=None, max_length=40)
    hours_sun: Optional[str] = Field(default=None, max_length=40)
    pickup_lat: Optional[float] = Field(default=None, ge=-90, le=90)
    pickup_lng: Optional[float] = Field(default=None, ge=-180, le=180)


class VendorReviewIn(BaseModel):
    decision: str = Field(pattern="^(approve|reject|suspend)$")
    feedback: Optional[str] = Field(default=None, max_length=1000)


class CategoryIn(BaseModel):
    name: str = Field(min_length=2, max_length=60)
    slug: str = Field(min_length=2, max_length=60)
    icon: str = Field(default="tag", max_length=40)


class UserAdminUpdateIn(BaseModel):
    is_active: Optional[bool] = None
    role: Optional[str] = Field(default=None, pattern="^(USER|ADMIN|DRIVER)$")
    vendor_status: Optional[str] = Field(default=None, pattern="^(NOT_VENDOR|PENDING|APPROVED|REJECTED|SUSPENDED)$")
    driver_status: Optional[str] = Field(default=None, pattern="^(NOT_DRIVER|PENDING|APPROVED|REJECTED|SUSPENDED)$")


class DriverRegisterIn(BaseModel):
    first_name: str = Field(min_length=1, max_length=60)
    last_name: str = Field(min_length=1, max_length=60)
    username: str = Field(min_length=3, max_length=40)
    email: str = Field(min_length=3, max_length=120)
    password: str = Field(min_length=8, max_length=128)
    phone: str = Field(default="", max_length=30)
    vehicle_type: str = Field(pattern="^(bike|motorcycle|car|van)$")
    license_plate: str = Field(default="", max_length=20)
    license_number: str = Field(min_length=1, max_length=60)
    id_document: str = Field(min_length=1, max_length=200)

    @field_validator("username")
    @classmethod
    def _valid_username(cls, v: str) -> str:
        if any(ch in v for ch in " <>:\"'/\\|?*"):
            raise ValueError("username contains invalid characters")
        return v.strip()

    @field_validator("email")
    @classmethod
    def _valid_email(cls, v: str) -> str:
        if not EMAIL_RE.match(v):
            raise ValueError("invalid email address")
        return v.lower().strip()


class DriverProfileIn(BaseModel):
    vehicle_type: Optional[str] = Field(default=None, pattern="^(bike|motorcycle|car|van)$")
    license_plate: Optional[str] = Field(default=None, max_length=20)
    license_number: Optional[str] = Field(default=None, max_length=60)
    bank_name: Optional[str] = Field(default=None, max_length=80)
    bank_routing: Optional[str] = Field(default=None, max_length=60)
    bank_account: Optional[str] = Field(default=None, max_length=60)
    is_online: Optional[bool] = None
    current_lat: Optional[float] = Field(default=None, ge=-90, le=90)
    current_lng: Optional[float] = Field(default=None, ge=-180, le=180)


class DeliveryStatusIn(BaseModel):
    status: str = Field(pattern="^(picked_up|in_transit|delivered|failed)$")
    failure_reason: Optional[str] = Field(default=None, max_length=500)


class DriverReviewIn(BaseModel):
    decision: str = Field(pattern="^(approve|reject|suspend)$")
    feedback: Optional[str] = Field(default=None, max_length=1000)
