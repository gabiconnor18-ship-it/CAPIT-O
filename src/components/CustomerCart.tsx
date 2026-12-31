import React, { useState, useEffect } from 'react';
import { useApp } from '../context/AppContext';
import { motion, AnimatePresence } from 'motion/react';
import { 
  ShoppingCart, Trash2, ArrowLeft, Plus, Minus, Tag, Truck, CreditCard, 
  ShieldCheck, QrCode, CheckCircle2, Ticket, Clock, Copy, Check, X,
  MapPin, AlertTriangle, Zap, Banknote, Receipt, NotebookPen, Gift, Lightbulb, Package
} from 'lucide-react';
import { Coupon, isMarketplaceDelivery } from '../types';
import { clientGetPaymentConfig, clientGetStoreSettings } from '../supabase';
import type { ReceivingPixPublic } from '../types';
import { AddressForm, formatAddress } from './AddressForm';
import { isValidCpf, maskCpfInput, cpfDigits } from '../cpf';

interface CustomerCartProps {
  onBackToShopping: () => void;
  onNavigateToProfile: () => void;
  /** Abre o login (sem perder carrinho/opções) quando finalizar sem conta. */
  onRequireLogin?: () => void;
}

export const CustomerCart: React.FC<CustomerCartProps> = ({
  onBackToShopping,
  onNavigateToProfile,
  onRequireLogin
}) => {
  const { 
    cart,
    updateCartQuantity,
    removeFromCart,
    user,
    placeOrder,
    refreshOrders,
    validateCoupon,
    clearCart,
    deliveryOptions,
    storeStatus,
    isLogged,
    addAddress
  } = useApp();

  // Navigation state inside cart: 'cart' | 'checkout' | 'success'
  const [cartStep, setCartStep] = useState<'cart' | 'checkout' | 'success'>('cart');
  
  // Checkout choices
  const [selectedAddressId, setSelectedAddressId] = useState(
    user.addresses.find(a => a.isDefault)?.id || user.addresses[0]?.id || ""
  );
  const [showAddressForm, setShowAddressForm] = useState(false);
  const [deliveryOption, setDeliveryOption] = useState<string>("retirada");
  const [paymentMethod, setPaymentMethod] = useState<string>("OnDelivery");
  const [pixEnabled, setPixEnabled] = useState<boolean>(false);
  const [receivingPix, setReceivingPix] = useState<ReceivingPixPublic | null>(null);
  const [copiedManualPix, setCopiedManualPix] = useState(false);
  const pixManualEnabled = Boolean(receivingPix?.pixKey);
  const pixAvailable = pixEnabled || pixManualEnabled;
  const [pixConfigLoaded, setPixConfigLoaded] = useState<boolean>(false);
  const [orderError, setOrderError] = useState("");
  // CPF na nota (opcional)
  const [cpfOnInvoice, setCpfOnInvoice] = useState(false);
  const [cpfInput, setCpfInput] = useState("");
  const [cpfError, setCpfError] = useState("");
  const [placingOrder, setPlacingOrder] = useState(false);
  const [orderNote, setOrderNote] = useState("");
  const [checkingPix, setCheckingPix] = useState(false);
  
  // Coupon state
  const [couponInput, setCouponInput] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState<Coupon | null>(null);
  const [couponDiscount, setCouponDiscount] = useState(0);
  const [validatingCoupon, setValidatingCoupon] = useState(false);
  const [couponError, setCouponError] = useState("");
  const [couponSuccess, setCouponSuccess] = useState(false);

  // Credit card form states
  const [cardNumber, setCardNumber] = useState("");
  const [cardName, setCardName] = useState("");
  const [cardExpiry, setCardExpiry] = useState("");
  const [cardCvv, setCardCvv] = useState("");

  // Placed order success tracker
  const [placedOrder, setPlacedOrder] = useState<any>(null);

  // Payment Modal states
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [pixTimer, setPixTimer] = useState(600); // 10 mins in seconds
  const [pixStatus, setPixStatus] = useState<'pending' | 'success'>('pending');
  const [copiedPix, setCopiedPix] = useState(false);

  const chosenDelivery =
    deliveryOptions.find(o => o.id === deliveryOption) || deliveryOptions[0];
  const storeClosed = !storeStatus.open;
  const chosenIsMarketplace = chosenDelivery ? isMarketplaceDelivery(chosenDelivery.id) : false;
  const blockedByClosedStore = storeClosed && !chosenIsMarketplace;
  const isPickup = chosenDelivery ?!chosenDelivery.requiresAddress : true;
  const needsAddress =!isPickup && user.addresses.length === 0;
  const selectedAddressValid = user.addresses.some(a => a.id === selectedAddressId);

  // Endereços podem carregar depois do login: mantém uma seleção válida,
  // preferindo o endereço principal.
  useEffect(() => {
    if (user.addresses.length === 0) {
      if (selectedAddressId) setSelectedAddressId("");
      return;
    }
    if (!user.addresses.some(a => a.id === selectedAddressId)) {
      setSelectedAddressId(
        user.addresses.find(a => a.isDefault)?.id || user.addresses[0].id
      );
    }
  }, [user.addresses, selectedAddressId]);

  // Opção desligada pelo admin some da lista: volta para a primeira ligada.
  useEffect(() => {
    if (deliveryOptions.length > 0 && !deliveryOptions.some(o => o.id === deliveryOption)) {
      setDeliveryOption(deliveryOptions[0].id);
    }
  }, [deliveryOptions, deliveryOption]);

  // Loja fechada: só Mercado Livre/iFood finalizam; troca a seleção
  // bloqueada pela primeira opção marketplace ligada, se houver.
  useEffect(() => {
    if (!storeClosed) return;
    const current = deliveryOptions.find(o => o.id === deliveryOption);
    if (current && isMarketplaceDelivery(current.id)) return;
    const marketplace = deliveryOptions.find(o => isMarketplaceDelivery(o.id));
    if (marketplace) setDeliveryOption(marketplace.id);
  }, [storeClosed, deliveryOptions, deliveryOption]);

  // PIX só é oferecido se o Mercado Pago estiver configurado no servidor.
  useEffect(() => {
    let cancelled = false;
    clientGetStoreSettings()
      .then(data => { if (!cancelled) setReceivingPix(data.receivingPix); })
      .catch(() => undefined);
    clientGetPaymentConfig()
      .then(cfg => {
        if (cancelled) return;
        setPixEnabled(cfg.pixEnabled);
        setPixConfigLoaded(true);
        if (cfg.pixEnabled) setPaymentMethod("PIX");
      })
      .catch(() => {
        if (!cancelled) {
          setPixEnabled(false);
          setPixConfigLoaded(true);
        }
      });
    return () => { cancelled = true; };
  }, []);

  // Countdown timer effect for PIX payment modal
  useEffect(() => {
    if (!showPaymentModal || pixStatus !== 'pending' || placedOrder?.paymentMethod !== 'PIX') return;
    
    const timer = setInterval(() => {
      setPixTimer(prev => {
        if (prev <= 1) {
          clearInterval(timer);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    
    return () => clearInterval(timer);
  }, [showPaymentModal, pixStatus, placedOrder]);

  const formatTime = (seconds: number) => {
    const m = Math.floor(seconds / 60).toString().padStart(2, '0');
    const s = (seconds % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  };

  const subtotal = cart.reduce((acc, item) => {
    const price = item.product.promoPrice || item.product.price;
    return acc + (price * item.quantity);
  }, 0);

  // Dynamic Shipping Cost
  // Taxa exibida é a configurada pelo admin e vinda do servidor;
  // o valor cobrado é sempre recalculado lá ao criar o pedido.
  const getShippingCost = () => chosenDelivery?.fee ?? 0;

  const shippingCost = getShippingCost();
  // Desconto vem da validação no servidor (prévia); o valor definitivo é o
  // total retornado pelo servidor ao criar o pedido.
  const discountCost = appliedCoupon ? couponDiscount : 0;
  const cashbackAvailable = Math.min(
    user.cashback,
    Math.max(0, subtotal + shippingCost - discountCost)
  );
  const finalTotal = Math.max(0, subtotal + shippingCost - discountCost - cashbackAvailable);

  const handleApplyCoupon = async () => {
    setCouponError("");
    setCouponSuccess(false);
    const code = couponInput.trim().toUpperCase();
    if (!code) {
      setCouponError("Por favor, insira o código de um cupom.");
      return;
    }
    setValidatingCoupon(true);
    try {
      const result = await validateCoupon(code);
      setAppliedCoupon(result.coupon);
      setCouponDiscount(result.discount);
      setCouponSuccess(true);
    } catch (err: any) {
      setAppliedCoupon(null);
      setCouponDiscount(0);
      setCouponError(err?.message || "Cupom inválido ou expirado.");
    } finally {
      setValidatingCoupon(false);
    }
  };

  const handleRemoveCoupon = () => {
    setAppliedCoupon(null);
    setCouponDiscount(0);
    setCouponSuccess(false);
    setCouponInput("");
  };

  // Carrinho mudou: a prévia do desconto pode ficar velha — revalida.
  useEffect(() => {
    if (!appliedCoupon || cart.length === 0) return;
    let cancelled = false;
    validateCoupon(appliedCoupon.code)
      .then(result => {
        if (!cancelled) setCouponDiscount(result.discount);
      })
      .catch(() => {
        if (!cancelled) {
          setAppliedCoupon(null);
          setCouponDiscount(0);
          setCouponSuccess(false);
          setCouponError("O cupom não é mais válido para este carrinho.");
        }
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subtotal]);

  const handleFinalizeOrder = async () => {
    setOrderError("");
    if (blockedByClosedStore) {
      setOrderError(`Loja fechada no momento. ${storeStatus.closedMessage} Escolha Mercado Livre ou iFood para o pedido ser aceito e entregue quando a loja reabrir.`);
      return;
    }
    if (!isLogged) {
      // Sem login não cria pedido: abre o login com aviso claro e
      // mantém carrinho e opções escolhidas para finalizar depois.
      setOrderError("Entre na sua conta para finalizar o pedido. Seu carrinho e suas escolhas ficam guardados aqui.");
      onRequireLogin?.();
      return;
    }
    if (!isPickup && !selectedAddressValid) {
      setOrderError("Cadastre e selecione um endereço de entrega para finalizar, ou escolha Retirada na Loja/Balcão.");
      setShowAddressForm(true);
      return;
    }
    if (cpfOnInvoice && !isValidCpf(cpfInput)) {
      setCpfError("CPF inválido. Confira o número ou escolha \"Não\" para seguir sem CPF na nota.");
      return;
    }
    setCpfError("");
    setPlacingOrder(true);
    try {
      const order = await placeOrder(
        paymentMethod,
        deliveryOption,
        selectedAddressId,
        appliedCoupon?.code || null,
        { cpfOnInvoice, cpf: cpfOnInvoice ? cpfDigits(cpfInput) : undefined },
        orderNote.trim()
      );
      setPlacedOrder(order);
      const expiresAt = order.pixExpiresAt ? Date.parse(order.pixExpiresAt) : NaN;
      setPixTimer(
        Number.isNaN(expiresAt)
          ? 1800
          : Math.max(0, Math.floor((expiresAt - Date.now()) / 1000))
      );
      setPixStatus(order.pixConfirmed ? 'success' : 'pending');
      setCopiedPix(false);
      setShowPaymentModal(true);
      setCartStep('success');
    } catch (err: any) {
      // Servidor recusou (login, PIX indisponível, estoque, cupom...):
      // carrinho intacto e mensagem honesta na tela.
      setOrderError(err?.message || "Não foi possível finalizar o pedido. Tente novamente.");
    } finally {
      setPlacingOrder(false);
    }
  };

  const handleCheckPixPayment = async () => {
    if (!placedOrder) return;
    setCheckingPix(true);
    try {
      const orders = await refreshOrders();
      const updated = orders.find(o => o.id === placedOrder.id);
      if (updated) {
        setPlacedOrder(updated);
        if (updated.pixConfirmed) setPixStatus('success');
      }
    } catch {
      // Mantém "aguardando": webhook confirma quando o MP aprovar.
    } finally {
      setCheckingPix(false);
    }
  };

  // Helper formatters
  const formatCardNumber = (value: string) => {
    const v = value.replace(/\s+/g, '').replace(/[^0-9]/gi, '');
    const matches = v.match(/\d{4,16}/g);
    const match = (matches && matches[0]) || '';
    const parts = [];

    for (let i = 0, len = match.length; i < len; i += 4) {
      parts.push(match.substring(i, i + 4));
    }

    if (parts.length > 0) {
      return parts.join(' ');
    } else {
      return v;
    }
  };

  return (
    <div className="space-y-4 pb-20 text-left">
      
      {/* HEADER SECTION WITH STEP TRACKING */}
      <div className="flex justify-between items-center bg-gray-50 dark:bg-gray-800 p-4 rounded-2xl border border-slate-100 dark:border-gray-700">
        <button 
          onClick={cartStep === 'checkout' ? () => setCartStep('cart') : onBackToShopping}
          className="flex items-center gap-1.5 text-xs font-semibold text-gray-600 dark:text-gray-300 hover:text-[#1565C0] cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>{cartStep === 'checkout' ? "Voltar ao Carrinho" : "Voltar às Compras"}</span>
        </button>
        
        <div className="flex gap-2 text-[10px] sm:text-xs font-semibold uppercase tracking-wider text-gray-400 select-none">
          <span className={cartStep === 'cart' ? 'text-[#1565C0] font-bold' : 'text-gray-400'}>1. Carrinho</span>
          <span>•</span>
          <span className={cartStep === 'checkout' ? 'text-[#1565C0] font-bold' : 'text-gray-400'}>2. Pagamento</span>
          <span>•</span>
          <span className={cartStep === 'success' ? 'text-emerald-600 font-bold' : 'text-gray-400'}>3. Sucesso</span>
        </div>
      </div>

      <AnimatePresence mode="wait">
        
        {/* STEP 1: SHOPPING CART */}
        {cartStep === 'cart' && (
          <motion.div 
            key="cart-step"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="grid grid-cols-1 lg:grid-cols-3 gap-5"
          >
            {/* Cart Items List */}
            <div className="lg:col-span-2 space-y-4">
              <h2 className="text-base sm:text-lg font-semibold text-gray-900 dark:text-white tracking-tight flex items-center gap-2">
                <ShoppingCart className="w-5 h-5 text-[#1565C0]" />
                Seu Carrinho ({cart.reduce((acc, item) => acc + item.quantity, 0)} {cart.reduce((acc, item) => acc + item.quantity, 0) === 1 ? 'item' : 'itens'})
              </h2>

              {cart.length === 0 ? (
                <div className="text-center py-16 bg-white dark:bg-gray-800 rounded-3xl border border-slate-100 dark:border-gray-700 space-y-3">
                  <ShoppingCart className="w-12 h-12 mx-auto text-gray-300" aria-hidden="true" />
                  <h3 className="text-sm font-semibold text-gray-700 dark:text-gray-300">Seu carrinho Capitão está vazio.</h3>
                  <p className="text-xs text-gray-400 max-w-xs mx-auto">Veja os produtos cadastrados e adicione o que você precisa.</p>
                  <button 
                    onClick={onBackToShopping}
                    className="bg-[#1565C0] hover:bg-[#1565C0]/90 text-white font-semibold py-2.5 px-5 rounded-xl text-xs cursor-pointer shadow-xs transition-all"
                  >
                    Começar a Comprar
                  </button>
                </div>
              ) : (
                <div className="space-y-3">
                  {cart.map(item => {
                    const price = item.product.promoPrice || item.product.price;
                    return (
                      <div 
                        key={item.product.id}
                        className="bg-white dark:bg-gray-800 p-3 sm:p-4 rounded-2xl border border-slate-100 dark:border-gray-700 flex items-center gap-3 sm:gap-4 shadow-2xs relative"
                      >
                        <img 
                          src={item.product.image} 
                          alt={item.product.name} 
                          className="w-16 h-16 sm:w-20 sm:h-20 object-cover rounded-xl bg-gray-50 border border-slate-100 shrink-0"
                          referrerPolicy="no-referrer"
                        />

                        <div className="flex-1 min-w-0 pr-4">
                          <span className="text-[9px] font-semibold text-[#1565C0] dark:text-blue-400 uppercase tracking-widest">{item.product.brand}</span>
                          <h4 className="text-xs sm:text-sm font-semibold text-gray-800 dark:text-gray-100 truncate">{item.product.name}</h4>
                          
                          <div className="flex items-center gap-2 mt-1">
                            <span className="text-xs sm:text-sm font-bold text-gray-950 dark:text-white">
                              R$ {price.toFixed(2)}
                            </span>
                            {item.product.promoPrice && (
                              <span className="text-[10px] text-gray-400 line-through">
                                R$ {item.product.price.toFixed(2)}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Quantity Controller & Delete */}
                        <div className="flex flex-col sm:flex-row items-center gap-2 shrink-0">
                          <div className="flex items-center border border-slate-100 dark:border-gray-700 rounded-lg overflow-hidden bg-gray-50 dark:bg-gray-900">
                            <button 
                              onClick={() => updateCartQuantity(item.product.id, item.quantity - 1)}
                              className="p-1 sm:p-1.5 hover:bg-gray-200 text-gray-500 cursor-pointer"
                            >
                              <Minus className="w-3 h-3" />
                            </button>
                            <span className="px-2.5 font-bold text-xs text-gray-850 dark:text-white">
                              {item.quantity}
                            </span>
                            <button 
                              onClick={() => updateCartQuantity(item.product.id, item.quantity + 1)}
                              className="p-1 sm:p-1.5 hover:bg-gray-200 text-gray-500 cursor-pointer"
                              disabled={item.quantity >= item.product.stock}
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                          </div>

                          <button
                            onClick={() => removeFromCart(item.product.id)}
                            className="p-2 text-gray-400 hover:text-red-500 transition-colors cursor-pointer"
                            title="Remover Item"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Checkout Ledger / Summary panel */}
            {cart.length > 0 && (
              <div className="space-y-4">
                <h3 className="text-[10px] font-bold uppercase text-gray-400 tracking-wider">Resumo do Pedido</h3>
                
                <div className="bg-white dark:bg-gray-800 rounded-2xl p-4 border border-slate-100 dark:border-gray-700 shadow-xs space-y-4">
                  {/* Coupon Application */}
                  <div className="space-y-2 pb-2 border-b border-gray-100 dark:border-gray-700">
                    <label className="text-[10px] font-bold text-gray-500 uppercase tracking-wider block">Cupom de Desconto</label>
                    {appliedCoupon ? (
                      <div className="flex items-center justify-between bg-emerald-50 dark:bg-emerald-950/20 p-2.5 rounded-xl border border-emerald-100 text-emerald-800 dark:text-emerald-400">
                        <div className="flex items-center gap-1.5 text-xs font-bold">
                          <Ticket className="w-4 h-4 text-emerald-600 animate-pulse" />
                          <span>ATIVO: <span className="font-extrabold">{appliedCoupon.code}</span></span>
                        </div>
                        <button 
                          onClick={handleRemoveCoupon}
                          className="text-[10px] font-bold uppercase hover:underline text-red-500 cursor-pointer"
                        >
                          Remover
                        </button>
                      </div>
                    ) : (
                      <div className="flex gap-1.5">
                        <div className="relative flex-1">
                          <input
                            type="text"
                            placeholder="Digite o código do cupom"
                            value={couponInput}
                            onChange={(e) => { setCouponInput(e.target.value); setCouponError(""); }}
                            className="w-full bg-gray-50 dark:bg-gray-900 border border-slate-100 dark:border-gray-700 px-3 py-2 rounded-xl text-xs text-gray-900 dark:text-white placeholder-gray-400 uppercase outline-none focus:ring-1 focus:ring-blue-500"
                          />
                          <Tag className="absolute right-3 top-2.5 w-3.5 h-3.5 text-gray-400 pointer-events-none" />
                        </div>
                        <button
                          onClick={handleApplyCoupon}
                          disabled={validatingCoupon}
                          className="bg-[#1565C0] hover:bg-[#1565C0]/90 disabled:opacity-50 text-white font-semibold text-xs px-4 rounded-xl cursor-pointer transition-all"
                        >
                          {validatingCoupon ? "Validando..." : "Aplicar"}
                        </button>
                      </div>
                    )}
                    {couponError && <p className="text-[10px] text-red-500 font-bold">{couponError}</p>}
                    {couponSuccess && <p className="text-[10px] text-emerald-600 font-bold"> Cupom ativado com sucesso! Aproveite.</p>}
                  </div>

                  {/* Summary math block */}
                  <div className="space-y-2 text-xs border-b border-gray-100 dark:border-gray-700 pb-3">
                    <div className="flex justify-between text-gray-600 dark:text-gray-400">
                      <span>Subtotal</span>
                      <span className="font-bold text-gray-800 dark:text-white">R$ {subtotal.toFixed(2)}</span>
                    </div>

                    <div className="flex justify-between text-gray-600 dark:text-gray-400">
                      <span>Desconto Cupom</span>
                      <span className="font-bold text-red-600">- R$ {discountCost.toFixed(2)}</span>
                    </div>

                    <div className="flex justify-between text-gray-600 dark:text-gray-400">
                      <span>Capitão Cashback Aplicado</span>
                      <span className="font-bold text-red-600">- R$ {cashbackAvailable.toFixed(2)}</span>
                    </div>

                    <p className="text-[9px] text-gray-400 font-medium leading-none">
                      Prévia: até R$ {cashbackAvailable.toFixed(2)} do seu cashback será abatido; o servidor confirma o total final.
                    </p>
                  </div>

                  {/* Estimated Delivery option quick info inside summary */}
                  <div className="space-y-1">
                    <div className="flex justify-between text-sm font-black text-gray-900 dark:text-white">
                      <span>Total Parcial</span>
                      <span>R$ {(subtotal - discountCost - cashbackAvailable > 0 ? subtotal - discountCost - cashbackAvailable : 0).toFixed(2)}</span>
                    </div>
                    <p className="text-[9px] text-gray-400 font-medium">Na próxima tela você escolhe retirada ou entrega e vê o frete antes de finalizar.</p>
                  </div>

                  <button
                    onClick={() => setCartStep('checkout')}
                    className="w-full bg-[#FBC02D] hover:bg-[#FBC02D]/90 text-slate-900 font-semibold py-3 rounded-xl text-xs sm:text-sm text-center shadow-xs cursor-pointer transition-all flex items-center justify-center gap-2 active:scale-95"
                  >
                    <span>Prosseguir para Pagamento</span>
                    <ArrowLeft className="w-4 h-4 rotate-180" />
                  </button>
                </div>
              </div>
            )}
          </motion.div>
        )}

        {/* STEP 2: CHECKOUT & PAYMENT */}
        {cartStep === 'checkout' && (
          <motion.div 
            key="checkout-step"
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            className="grid grid-cols-1 lg:grid-cols-3 gap-5"
          >
            {/* Options configuration */}
            <div className="lg:col-span-2 space-y-4">
              {storeClosed && (
                <div role="alert" className="bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 rounded-3xl p-4 space-y-1">
                  <p className="text-sm font-extrabold text-red-700 dark:text-red-300 flex items-center gap-1.5">
                    <AlertTriangle className="w-4 h-4" aria-hidden="true" /> Loja fechada no momento
                  </p>
                  <p className="text-xs text-red-700/90 dark:text-red-200/90 leading-relaxed">
                    {storeStatus.closedMessage} Você pode montar o carrinho normalmente.
                    Pedidos pelo <strong>Mercado Livre</strong> ou <strong>iFood</strong> são
                    aceitos agora e a separação/entrega acontece quando a loja reabrir.
                  </p>
                </div>
              )}
              {/* 1. Address Section */}
              <div className="bg-white dark:bg-gray-800 rounded-3xl p-4 border border-slate-100 dark:border-gray-700 shadow-xs space-y-3">
                <h3 className="text-sm font-semibold text-gray-900 dark:text-white tracking-tight flex items-center gap-1.5">
                  <MapPin className="w-5 h-5 text-[#1565C0]" aria-hidden="true" />
                  Endereço de Entrega
                </h3>
                
                {isPickup && (
                  <p className="text-[11px] text-gray-500 dark:text-gray-400 bg-gray-50 dark:bg-gray-900/60 border border-gray-100 dark:border-gray-700 rounded-xl p-2.5">
                    {chosenDelivery?.label || 'Retirada'} selecionado — endereço de entrega não é obrigatório. Se escolher entrega, cadastre um endereço abaixo.
                  </p>
                )}

                {needsAddress && !showAddressForm && (
                  <div className="bg-amber-50 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/40 rounded-xl p-3 space-y-2.5">
                    <p className="text-xs font-bold text-amber-800 dark:text-amber-400">
                      Você ainda não tem endereço de entrega cadastrado.
                    </p>
                    <p className="text-[11px] text-amber-700 dark:text-amber-500 leading-relaxed">
                      Para receber em casa, cadastre um endereço. Ou escolha Retirada na Loja/Balcão, que não precisa de endereço.
                    </p>
                  </div>
                )}

                <div className="grid grid-cols-1 gap-2.5">
                  {user.addresses.map(addr => (
                    <div
                      key={addr.id}
                      onClick={() => setSelectedAddressId(addr.id)}
                      className={`p-3 rounded-xl border cursor-pointer transition-all text-left flex justify-between items-center gap-3 ${
                        selectedAddressId === addr.id
                          ? 'border-[#1565C0] bg-[#1565C0]/5 dark:bg-[#1565C0]/10'
                          : 'border-gray-200 dark:border-gray-700 hover:border-gray-300'
                      }`}
                    >
                      <div className="text-xs min-w-0">
                        <p className="font-semibold text-gray-800 dark:text-white">
                          {addr.nickname ? `${addr.nickname} — ` : ''}{addr.street}, {addr.number}
                          {addr.isDefault && <span className="bg-[#1565C0] text-white text-[8px] px-1.5 py-0.5 rounded font-bold uppercase ml-1.5">Principal</span>}
                        </p>
                        <p className="text-gray-500 dark:text-gray-400 mt-0.5 leading-relaxed">{formatAddress(addr)}</p>
                      </div>
                      <div className={`w-4 h-4 rounded-full border-2 flex items-center justify-center shrink-0 ${selectedAddressId === addr.id ? 'border-[#1565C0]' : 'border-gray-300'}`}>
                        {selectedAddressId === addr.id && <div className="w-2.5 h-2.5 bg-[#1565C0] rounded-full" />}
                      </div>
                    </div>
                  ))}
                </div>

                {!showAddressForm ? (
                  <button
                    type="button"
                    onClick={() => setShowAddressForm(true)}
                    className="w-full border-2 border-dashed border-[#1565C0]/40 hover:border-[#1565C0] hover:bg-[#1565C0]/5 text-[#1565C0] dark:text-blue-400 font-bold px-4 py-3 rounded-xl text-xs flex items-center justify-center gap-1.5 cursor-pointer transition-all active:scale-95"
                  >
                    <Plus className="w-4 h-4" />
                    Cadastrar endereço de entrega
                  </button>
                ) : (
                  <div className="border border-[#1565C0]/30 dark:border-gray-700 rounded-2xl p-3.5 sm:p-4 space-y-3 bg-gray-50/60 dark:bg-gray-900/40">
                    <h4 className="text-xs font-bold text-gray-900 dark:text-white uppercase tracking-tight">
                      Novo endereço de entrega
                    </h4>
                    {!isLogged && (
                      <p className="text-[11px] text-amber-700 dark:text-amber-400 font-semibold bg-amber-50 dark:bg-amber-950/20 border border-amber-100 dark:border-amber-900/40 rounded-xl p-2.5">
                        Entre na sua conta para salvar o endereço e finalizar o pedido.
                      </p>
                    )}
                    <AddressForm
                      forceDefault={user.addresses.length === 0}
                      submitLabel="Salvar e usar este endereço"
                      onCancel={() => setShowAddressForm(false)}
                      onSubmit={async (data) => {
                        const saved = await addAddress(data);
                        setSelectedAddressId(saved.id);
                        setShowAddressForm(false);
                        setOrderError("");
                      }}
                    />
                  </div>
                )}
              </div>

              {/* 2. Delivery Options */}
              <div className="bg-white dark:bg-gray-800 rounded-3xl p-4 border border-slate-100 dark:border-gray-700 shadow-xs space-y-3">
                <h3 className="text-sm font-semibold text-gray-900 dark:text-white tracking-tight flex items-center gap-1.5">
                  <Truck className="w-4.5 h-4.5 text-[#1565C0]" />
                  Método de Envio
                </h3>

                <p className="text-[11px] text-gray-500 dark:text-gray-400">
                  Escolha como quer receber: retirada/balcão na loja ou envio por
                  Entrega Local, Mercado Livre, Shopee, iFood, Expresso ou Transportadora.
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  {deliveryOptions.map(opt => {
                    const blocked = storeClosed && !isMarketplaceDelivery(opt.id);
                    return (
                    <div
                      key={opt.id}
                      onClick={() => { if (!blocked) setDeliveryOption(opt.id); }}
                      aria-disabled={blocked}
                      className={`p-3 rounded-xl border transition-all text-left flex flex-col justify-between ${
                        blocked
                          ? 'border-gray-200 dark:border-gray-700 opacity-45 cursor-not-allowed'
                          : deliveryOption === opt.id
                            ? 'border-[#1565C0] bg-[#1565C0]/5 dark:bg-[#1565C0]/10 cursor-pointer'
                            : 'border-gray-200 dark:border-gray-700 hover:border-gray-300 cursor-pointer'
                      }`}
                    >
                      <div>
                        <p className="text-xs font-semibold text-gray-850 dark:text-white leading-tight">{opt.label}</p>
                        <p className="text-[10px] text-gray-500 dark:text-gray-400 mt-0.5">{opt.desc}</p>
                        {storeClosed && isMarketplaceDelivery(opt.id) && (
                          <p className="text-[10px] font-bold text-emerald-700 dark:text-emerald-400 mt-1">Aceito com a loja fechada — entrega quando reabrir</p>
                        )}
                        {blocked && (
                          <p className="text-[10px] font-bold text-red-600 dark:text-red-400 mt-1">Indisponível com a loja fechada</p>
                        )}
                      </div>
                      <span className="text-xs font-bold text-[#1565C0] dark:text-blue-400 mt-3 block">
                        {opt.fee === 0 ? "GRÁTIS" : `R$ ${opt.fee.toFixed(2)}`}
                      </span>
                    </div>
                    );
                  })}
                </div>
                {storeClosed && chosenIsMarketplace && (
                  <p className="text-[11px] font-bold text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/20 border border-emerald-100 dark:border-emerald-900/40 rounded-xl p-2.5">
                    Pedido {chosenDelivery?.label} aceito mesmo com a loja fechada: a separação e a entrega acontecem quando a loja reabrir.
                  </p>
                )}
              </div>

              {/* 3. Payment Option Selection */}
              <div className="bg-white dark:bg-gray-800 rounded-3xl p-4 border border-slate-100 dark:border-gray-700 shadow-xs space-y-3">
                <h3 className="text-sm font-semibold text-gray-900 dark:text-white tracking-tight flex items-center gap-1.5">
                  <CreditCard className="w-4.5 h-4.5 text-[#1565C0]" />
                  Opção de Pagamento
                </h3>

                <div className="grid grid-cols-2 gap-2 pb-2">
                  {[
                    { id: "PIX", label: pixAvailable ? "PIX" : "PIX (indisponível)", icon: <Zap className="w-5 h-5 text-amber-500" aria-hidden="true" /> },
                    { id: "OnDelivery", label: "Na Entrega", icon: <Banknote className="w-5 h-5 text-emerald-600" aria-hidden="true" /> }
                  ].map(pay => (
                    <button
                      key={pay.id}
                      disabled={pay.id === "PIX" && !pixAvailable}
                      onClick={() => setPaymentMethod(pay.id)}
                      className={`py-2 px-3 rounded-xl border font-bold text-xs flex flex-col items-center gap-1 cursor-pointer transition-all ${
                        paymentMethod === pay.id
                          ? 'border-[#1565C0] bg-[#1565C0] text-white'
                          : 'border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-700 dark:text-gray-350 hover:border-gray-300'
                      }`}
                    >
                      <span className="text-lg select-none">{pay.icon}</span>
                      <span className="text-[10px]">{pay.label}</span>
                    </button>
                  ))}
                </div>

                {/* Sub-form based on choice */}
                <div className="p-3 bg-gray-50 dark:bg-gray-900/60 rounded-xl border border-gray-150 dark:border-gray-850">
                  {paymentMethod === 'PIX' && pixEnabled && (
                    <div className="text-center space-y-2 py-1">
                      <p className="text-xs text-gray-600 dark:text-gray-300 leading-snug">
                        Ao finalizar, geramos um QR Code PIX do Mercado Pago com o valor exato do pedido. A confirmação é automática após o pagamento.
                      </p>
                    </div>
                  )}
                  {paymentMethod === 'PIX' && !pixEnabled && pixManualEnabled && receivingPix && (
                    <div className="text-center space-y-2 py-1">
                      <p className="text-xs text-gray-600 dark:text-gray-300 leading-snug">
                        Pague direto na conta da loja pela chave PIX abaixo e envie o comprovante
                        pelo atendimento. A loja confere e confirma seu pagamento.
                      </p>
                      <p className="text-[11px] font-bold text-gray-800 dark:text-gray-100">
                        {receivingPix.receiverName}{receivingPix.bankName ? ` • ${receivingPix.bankName}` : ''}
                      </p>
                      <div className="flex gap-2">
                        <input type="text" readOnly value={receivingPix.pixKey} aria-label="Chave PIX da loja"
                          className="flex-1 min-w-0 bg-white dark:bg-gray-900 border border-emerald-200 dark:border-emerald-900 px-3 py-2 rounded-xl text-[11px] font-mono text-center outline-none select-all" />
                        <button type="button"
                          onClick={() => { navigator.clipboard.writeText(receivingPix.pixKey); setCopiedManualPix(true); setTimeout(() => setCopiedManualPix(false), 3000); }}
                          className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold px-3 py-2 rounded-xl text-[10px] uppercase cursor-pointer shrink-0">
                          {copiedManualPix ? 'Copiada!' : 'Copiar chave'}
                        </button>
                      </div>
                    </div>
                  )}
                  {!pixAvailable && pixConfigLoaded && (
                    <p className="text-center text-[11px] text-amber-700 dark:text-amber-400 font-semibold py-1">
                      Pagamento PIX indisponível no momento — escolha pagar na entrega/retirada.
                    </p>
                  )}

                  {paymentMethod === 'OnDelivery' && (
                    <div className="text-center py-2 space-y-1">
                      <p className="text-xs font-bold text-gray-800 dark:text-gray-200">Pagamento na Entrega / Retirada</p>
                      <p className="text-[10px] text-gray-500 dark:text-gray-400 leading-snug">
                        Você paga no recebimento ou na retirada. Combine a forma de pagamento com a loja ao confirmar o pedido; não pague antes sem confirmação.
                      </p>
                    </div>
                  )}
                </div>
              </div>

              {/* 4. CPF na nota */}
              <div className="bg-white dark:bg-gray-800 rounded-3xl p-4 border border-slate-100 dark:border-gray-700 shadow-xs space-y-3">
                <h3 className="text-sm font-semibold text-gray-900 dark:text-white tracking-tight flex items-center gap-1.5">
                  <Receipt className="w-5 h-5 text-[#1565C0]" aria-hidden="true" />
                  Precisa de CPF na nota?
                </h3>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => { setCpfOnInvoice(true); setCpfError(""); }}
                    className={`py-2.5 rounded-xl border font-bold text-xs cursor-pointer transition-all ${cpfOnInvoice ? 'border-[#1565C0] bg-[#1565C0] text-white' : 'border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300 hover:border-gray-300'}`}
                  >
                    Sim, colocar meu CPF
                  </button>
                  <button
                    type="button"
                    onClick={() => { setCpfOnInvoice(false); setCpfError(""); }}
                    className={`py-2.5 rounded-xl border font-bold text-xs cursor-pointer transition-all ${!cpfOnInvoice ? 'border-[#1565C0] bg-[#1565C0] text-white' : 'border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300 hover:border-gray-300'}`}
                  >
                    Não precisa
                  </button>
                </div>
                {cpfOnInvoice && (
                  <div className="space-y-1.5">
                    <label htmlFor="checkout-cpf" className="block text-[11px] font-bold uppercase tracking-wider text-gray-500 dark:text-gray-400">
                      CPF para a nota
                    </label>
                    <input
                      id="checkout-cpf"
                      value={cpfInput}
                      onChange={e => { setCpfInput(maskCpfInput(e.target.value)); setCpfError(""); }}
                      placeholder="000.000.000-00"
                      inputMode="numeric"
                      autoComplete="off"
                      className="w-full bg-gray-50 dark:bg-gray-900/60 border border-gray-200 dark:border-gray-700 rounded-xl px-3.5 py-3 text-sm font-semibold text-gray-900 dark:text-white placeholder:text-gray-400 outline-none focus:border-[#1565C0]"
                    />
                    <p className="text-[10px] text-gray-500 dark:text-gray-400">Usado só para emitir a nota do seu pedido.</p>
                  </div>
                )}
                {cpfError && (
                  <p className="text-[11px] text-red-600 dark:text-red-400 font-bold bg-red-50 dark:bg-red-950/20 border border-red-100 dark:border-red-900/40 rounded-xl p-2.5">{cpfError}</p>
                )}
              </div>

              {/* 5. Observação do pedido */}
              <div className="bg-white dark:bg-gray-800 rounded-3xl p-4 border border-slate-100 dark:border-gray-700 shadow-xs space-y-3">
                <h3 className="text-sm font-semibold text-gray-900 dark:text-white tracking-tight flex items-center gap-1.5">
                  <NotebookPen className="w-5 h-5 text-[#1565C0]" aria-hidden="true" />
                  Observação do pedido <span className="text-[10px] font-bold text-gray-400 uppercase">(opcional)</span>
                </h3>
                <label htmlFor="checkout-note" className="sr-only">Observação do pedido</label>
                <textarea
                  id="checkout-note"
                  value={orderNote}
                  onChange={e => setOrderNote(e.target.value.slice(0, 500))}
                  rows={3}
                  maxLength={500}
                  placeholder="Ex.: embrulhar para presente, entregar na portaria, retirar no fim da tarde..."
                  className="w-full bg-gray-50 dark:bg-gray-900/60 border border-gray-200 dark:border-gray-700 rounded-xl px-3.5 py-3 text-sm font-medium text-gray-900 dark:text-white placeholder:text-gray-400 outline-none focus:border-[#1565C0] resize-y"
                />
                <p className="text-[10px] text-gray-500 dark:text-gray-400">A loja vê essa observação na comanda do pedido.</p>
              </div>
            </div>

            {/* Financial math summary panel & Finalize order */}
            <div className="space-y-4">
              <h3 className="text-[10px] font-bold uppercase text-gray-400 tracking-wider">Fechamento do Pedido</h3>
              
              <div className="bg-white dark:bg-gray-800 rounded-3xl p-4 border border-slate-100 dark:border-gray-700 shadow-md space-y-4">
                <div className="space-y-2 text-xs border-b border-gray-100 dark:border-gray-700 pb-3">
                  <div className="flex justify-between text-gray-500 dark:text-gray-400">
                    <span>Subtotal</span>
                    <span>R$ {subtotal.toFixed(2)}</span>
                  </div>

                  <div className="flex justify-between text-gray-500 dark:text-gray-400">
                    <span>Custo do Frete ({chosenDelivery?.label || deliveryOption})</span>
                    <span className="font-semibold text-gray-800 dark:text-white">
                      {shippingCost === 0 ? "GRÁTIS" : `R$ ${shippingCost.toFixed(2)}`}
                    </span>
                  </div>

                  {appliedCoupon && (
                    <div className="flex justify-between text-gray-500 dark:text-gray-400">
                      <span>Cupom ({appliedCoupon.code})</span>
                      <span className="font-bold text-red-600">- R$ {discountCost.toFixed(2)}</span>
                    </div>
                  )}

                  {cashbackAvailable > 0 && (
                    <div className="flex justify-between text-gray-500 dark:text-gray-400">
                      <span>Cashback Descontado</span>
                      <span className="font-bold text-red-600">- R$ {cashbackAvailable.toFixed(2)}</span>
                    </div>
                  )}

                </div>

                <div className="flex justify-between text-base font-semibold text-gray-900 dark:text-white">
                  <span>Total Geral</span>
                  <span className="text-lg font-bold text-[#1565C0] dark:text-blue-400">
                    R$ {finalTotal.toFixed(2)}
                  </span>
                </div>

                <div className="bg-slate-50 dark:bg-gray-800/50 p-3 rounded-xl text-[10px] text-gray-500 dark:text-gray-400 leading-snug border border-slate-100 dark:border-gray-700">
                  <Gift className="w-4 h-4 inline -mt-0.5 text-amber-500" aria-hidden="true" /> <strong>Sua recompensa de fidelidade:</strong> Ao finalizar este pedido, você ganhará <strong>R$ {(subtotal * 0.05).toFixed(2)}</strong> de Capitão Cashback para usar na próxima compra, além de <strong>{Math.floor(subtotal / 5)} pontos</strong> de fidelidade!
                </div>

                {orderError && (
                  <p className="text-[11px] text-red-600 dark:text-red-400 font-bold bg-red-50 dark:bg-red-950/20 border border-red-100 dark:border-red-900/40 rounded-xl p-2.5">
                    {orderError}
                  </p>
                )}
                {!isPickup && !selectedAddressValid && (
                  <p className="text-[11px] text-amber-700 dark:text-amber-400 font-bold bg-amber-50 dark:bg-amber-950/20 border border-amber-100 dark:border-amber-900/40 rounded-xl p-2.5">
                    Cadastre um endereço de entrega acima para finalizar — ou escolha Retirada na Loja/Balcão.
                  </p>
                )}
                <button
                  onClick={handleFinalizeOrder}
                  disabled={placingOrder || blockedByClosedStore}
                  className="w-full bg-[#1565C0] hover:bg-[#1565C0]/90 disabled:opacity-50 text-white font-semibold py-3 rounded-xl text-xs sm:text-sm text-center shadow-xs cursor-pointer transition-all flex items-center justify-center gap-2 active:scale-95"
                >
                  <ShieldCheck className="w-5 h-5 text-[#FBC02D]" />
                  <span>{placingOrder
                    ? "Registrando pedido..."
                    :!isLogged
                      ? "Entrar para finalizar o pedido"
                    : blockedByClosedStore
                      ? "Loja fechada no momento"
                    : (!isPickup && !selectedAddressValid
                      ? "Cadastrar endereço para finalizar"
                      : "Confirmar e Finalizar Pedido")}</span>
                </button>
                <p className="text-[9px] text-gray-400 text-center">
                  Total final confirmado pelo servidor ao registrar o pedido.
                </p>
              </div>
            </div>
          </motion.div>
        )}

        {/* STEP 3: SUCCESS AND INTERACTIVE QR CODE */}
        {cartStep === 'success' && placedOrder && (
          <motion.div 
            key="success-step"
            initial={{ opacity: 0, scale: 0.98 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 0.98 }}
            className="max-w-xl mx-auto bg-white dark:bg-gray-800 p-6 sm:p-8 rounded-3xl shadow-md border border-slate-100 dark:border-gray-700 text-center space-y-6"
          >
            <div className="space-y-2">
              <CheckCircle2 className="w-16 h-16 text-emerald-600 mx-auto" />
              <h2 className="text-xl sm:text-2xl font-bold text-gray-900 dark:text-white tracking-tight">
                Pedido Registrado! 
              </h2>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                {placedOrder.paymentMethod === 'PIX' && !placedOrder.pixConfirmed
                  ? "Falta só pagar o PIX abaixo para confirmarmos o pagamento."
                  : "Seu pedido foi registrado no servidor da Capitão Embalagens."}
              </p>
            </div>

            {/* Receipt Summary Box */}
            <div className="bg-gray-50 dark:bg-gray-900/60 p-4 rounded-2xl border border-slate-100 dark:border-gray-850 text-left space-y-2.5 text-xs">
              <div className="flex justify-between font-mono">
                <span className="text-gray-400">Código do Pedido:</span>
                <span className="font-bold text-gray-900 dark:text-white">{placedOrder.id}</span>
              </div>
              <div className="flex justify-between font-mono">
                <span className="text-gray-400">Método de Envio:</span>
                <span className="font-bold text-gray-900 dark:text-white">{placedOrder.deliveryOption}</span>
              </div>
              <div className="flex justify-between font-mono">
                <span className="text-gray-400">Método de Pagamento:</span>
                <span className="font-bold text-gray-900 dark:text-white">{placedOrder.paymentMethod}</span>
              </div>
              <div className="flex justify-between font-mono">
                <span className="text-gray-400">Código interno do pedido:</span>
                <span className="font-bold text-[#1565C0] dark:text-blue-400">{placedOrder.trackingCode}</span>
              </div>
              <div className="border-t border-gray-200 dark:border-gray-800 pt-2.5 flex justify-between font-mono font-bold text-sm text-gray-900 dark:text-white">
                <span>Total do Pedido:</span>
                <span>R$ {placedOrder.total.toFixed(2)}</span>
              </div>
            </div>

            <div className="bg-blue-50 dark:bg-blue-950/20 border border-blue-100 dark:border-blue-900/40 rounded-2xl p-4 text-left text-xs text-blue-950 dark:text-blue-100 space-y-1.5">
              <h3 className="font-bold">E agora?</h3>
              <p>1. Guarde o código do pedido acima.</p>
              <p>2. Acompanhe o status em Minha Conta → Meus pedidos.</p>
              <p>3. A loja confirma prazo e detalhes de retirada/entrega após registrar o pedido.</p>
              {placedOrder.paymentMethod !== 'PIX' && <p>4. Pague somente no recebimento ou na retirada, conforme combinado com a loja.</p>}
            </div>

            {/* PIX manual: chave da loja para pagar direto + comprovante */}
            {placedOrder.paymentMethod === 'PIX' && !placedOrder.pixConfirmed && !placedOrder.pixQrCode && receivingPix && (
              <div className="bg-emerald-50/50 dark:bg-emerald-950/20 p-5 rounded-2xl border border-emerald-100 space-y-3">
                <div className="text-center space-y-1">
                  <h4 className="text-xs font-bold text-emerald-800 dark:text-emerald-400 flex items-center justify-center gap-1">
                    <QrCode className="w-4 h-4" /> PAGAMENTO PIX — DIRETO NA CONTA DA LOJA
                  </h4>
                  <p className="text-[11px] text-gray-600 dark:text-gray-300 leading-snug">
                    Pague <strong>R$ {placedOrder.total.toFixed(2)}</strong> para{' '}
                    <strong>{receivingPix.receiverName}</strong>
                    {receivingPix.bankName ? ` (${receivingPix.bankName})` : ''} usando a chave abaixo
                    e envie o comprovante pelo atendimento, informando o código do pedido.
                    A loja confere e confirma o pagamento.
                  </p>
                </div>
                <div className="flex gap-2">
                  <input type="text" readOnly value={receivingPix.pixKey} aria-label="Chave PIX da loja"
                    className="flex-1 min-w-0 bg-white dark:bg-gray-900 border border-emerald-200 dark:border-emerald-900 px-3 py-2 rounded-xl text-[11px] font-mono text-center outline-none select-all" />
                  <button type="button"
                    onClick={() => { navigator.clipboard.writeText(receivingPix.pixKey); setCopiedManualPix(true); setTimeout(() => setCopiedManualPix(false), 3000); }}
                    className="bg-emerald-600 hover:bg-emerald-500 text-white font-bold px-3 py-2 rounded-xl text-[10px] uppercase cursor-pointer shrink-0">
                    {copiedManualPix ? 'Copiada!' : 'Copiar chave'}
                  </button>
                </div>
              </div>
            )}

            {/* PIX real do Mercado Pago (QR gerado pelo servidor) */}
            {placedOrder.paymentMethod === 'PIX' && !placedOrder.pixConfirmed && placedOrder.pixQrCode && (
              <div className="bg-emerald-50/50 dark:bg-emerald-950/20 p-5 rounded-2xl border border-emerald-100 space-y-4">
                <div className="text-center space-y-1">
                  <h4 className="text-xs font-bold text-emerald-800 dark:text-emerald-400 flex items-center justify-center gap-1">
                    <QrCode className="w-4 h-4" />
                    PAGAMENTO PIX — MERCADO PAGO
                  </h4>
                  <p className="text-[10px] text-gray-500 dark:text-gray-400 leading-snug">
                    Aponte a câmera do seu celular para o QR Code ou copie o código PIX copia e cola.
                  </p>
                </div>
                {placedOrder.pixQrCodeBase64 ? (
                  <img
                    src={`data:image/png;base64,${placedOrder.pixQrCodeBase64}`}
                    alt="QR Code PIX do Mercado Pago"
                    className="w-44 h-44 mx-auto bg-white p-2 rounded-xl shadow-xs border border-gray-100"
                  />
                ) : (
                  <p className="text-[11px] text-amber-700 dark:text-amber-400 font-semibold text-center">
                    QR Code não retornado pelo Mercado Pago. Use o código copia e cola abaixo ou fale com a loja.
                  </p>
                )}
                {placedOrder.pixQrCode && (
                  <div className="space-y-1.5">
                    <input
                      type="text"
                      readOnly
                      value={placedOrder.pixQrCode}
                      className="w-full bg-white dark:bg-gray-900 border border-emerald-100 dark:border-emerald-950 px-3 py-2 rounded-xl text-[9px] font-mono text-center outline-none select-all"
                    />
                    <button
                      onClick={() => {
                        navigator.clipboard.writeText(placedOrder.pixQrCode);
                        setCopiedPix(true);
                        setTimeout(() => setCopiedPix(false), 3000);
                      }}
                      className="w-full bg-emerald-600 hover:bg-emerald-500 text-white font-bold py-2.5 rounded-xl text-[10px] uppercase cursor-pointer"
                    >
                      {copiedPix ? " CÓDIGO COPIADO!" : "COPIAR CÓDIGO PIX"}
                    </button>
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-col sm:flex-row gap-2.5 justify-center">
              <button 
                onClick={() => setShowPaymentModal(true)}
                className="bg-amber-500 hover:bg-amber-600 text-white font-semibold py-2.5 px-5 rounded-xl text-xs cursor-pointer shadow-xs flex items-center justify-center gap-1.5 transition-all"
              >
                Ver instruções de pagamento
              </button>
              <button 
                onClick={onNavigateToProfile}
                className="bg-[#1565C0] hover:bg-[#1565C0]/90 text-white font-semibold py-2.5 px-5 rounded-xl text-xs cursor-pointer shadow-xs flex items-center justify-center gap-1.5 transition-all"
              >
                Ver meus pedidos
              </button>
              <button 
                onClick={() => { clearCart(); setCartStep('cart'); onBackToShopping(); }}
                className="bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-800 dark:text-white font-semibold py-2.5 px-5 rounded-xl text-xs cursor-pointer"
              >
                Voltar à Loja Principal
              </button>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* FLOATING PAYMENT MODAL OVERLAY */}
      <AnimatePresence>
        {showPaymentModal && placedOrder && (
          <div className="fixed inset-0 z-50 overflow-y-auto flex items-center justify-center p-4 bg-black/75 backdrop-blur-md">
            {/* Backdrop click to close */}
            <div className="fixed inset-0 bg-slate-900/40" onClick={() => setShowPaymentModal(false)} />
            
            <motion.div
              initial={{ opacity: 0, scale: 0.92, y: 15 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.92, y: 15 }}
              className="bg-white dark:bg-gray-900 w-full max-w-md rounded-3xl shadow-2xl overflow-hidden border border-gray-150 dark:border-gray-800 p-6 relative text-center space-y-5 z-10"
            >
              {/* Close Icon */}
              <button 
                onClick={() => setShowPaymentModal(false)}
                className="absolute top-4 right-4 text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors p-1.5 rounded-full hover:bg-gray-100 dark:hover:bg-gray-800 cursor-pointer"
                aria-label="Fechar"
              >
                <X className="w-4 h-4" />
              </button>

              <div className="space-y-1.5">
                <div className="mx-auto w-12 h-12 bg-blue-50 dark:bg-blue-950/40 rounded-full flex items-center justify-center border border-blue-100 dark:border-blue-900/40">
                  <ShieldCheck className="w-6 h-6 text-[#1565C0] dark:text-blue-400" />
                </div>
                <h3 className="text-base font-black text-gray-900 dark:text-white tracking-tight">
                  Checkout Seguro Capitão
                </h3>
                <p className="text-[11px] text-gray-550 dark:text-gray-400">
                  Pedido <span className="font-mono font-bold text-gray-950 dark:text-white">#{placedOrder.id}</span> • Total: <span className="font-bold text-[#1565C0] dark:text-blue-400">R$ {placedOrder.total.toFixed(2)}</span>
                </p>
              </div>

              {placedOrder.paymentMethod === 'PIX' ? (
                <div className="space-y-4">
                  <div className="p-3 bg-blue-50/60 dark:bg-blue-950/20 border border-blue-100 dark:border-blue-900/45 rounded-2xl flex flex-col items-center justify-center space-y-1">
                    <div className="flex items-center gap-1.5 text-xs font-bold text-[#1565C0] dark:text-blue-400">
                      <Clock className="w-3.5 h-3.5" />
                      <span>{pixStatus === 'success' ? 'PAGAMENTO PIX CONFIRMADO' : 'AGUARDANDO PAGAMENTO PIX'}</span>
                    </div>
                    {pixStatus === 'pending' && (
                      <p className="text-[10px] text-gray-500 dark:text-gray-400">
                        QR Code expira em: <span className="font-mono font-bold text-red-500">{formatTime(pixTimer)}</span>
                      </p>
                    )}
                  </div>

                  {pixStatus === 'pending' ? (
                    <>
                      {placedOrder.pixQrCodeBase64 ? (
                        <img
                          src={`data:image/png;base64,${placedOrder.pixQrCodeBase64}`}
                          alt="QR Code PIX do Mercado Pago"
                          className="w-48 h-48 mx-auto bg-white p-2.5 rounded-2xl shadow-xs border border-gray-150"
                        />
                      ) : (
                        <p className="text-[11px] text-amber-700 dark:text-amber-400 font-semibold">
                          QR Code não retornado pelo Mercado Pago. Use o código copia e cola abaixo.
                        </p>
                      )}
                      {placedOrder.pixQrCode && (
                        <div className="space-y-2">
                          <p className="text-[10px] text-gray-500 dark:text-gray-400">
                            Ou copie o código PIX e cole no aplicativo do seu banco:
                          </p>
                          <div className="flex gap-1.5">
                            <input
                              type="text"
                              readOnly
                              value={placedOrder.pixQrCode}
                              className="flex-1 bg-gray-50 dark:bg-gray-850 border border-gray-200 dark:border-gray-800 px-3 py-2.5 rounded-xl text-[9px] font-mono outline-none select-all text-gray-600 dark:text-gray-300"
                            />
                            <button
                              onClick={() => {
                                navigator.clipboard.writeText(placedOrder.pixQrCode);
                                setCopiedPix(true);
                                setTimeout(() => setCopiedPix(false), 3000);
                              }}
                              className="bg-[#1565C0] hover:bg-[#1565C0]/90 text-white p-2.5 rounded-xl cursor-pointer flex items-center justify-center transition-all shrink-0"
                              title="Copiar código PIX"
                            >
                              {copiedPix ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                            </button>
                          </div>
                        </div>
                      )}
                      <p className="text-[10px] text-gray-500 dark:text-gray-400 leading-relaxed">
                        A confirmação é automática pelo Mercado Pago — não precisa enviar comprovante.
                      </p>
                      <button
                        onClick={handleCheckPixPayment}
                        disabled={checkingPix}
                        className="w-full bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white font-extrabold py-2.5 rounded-xl text-xs cursor-pointer shadow-md transition-all active:scale-95"
                      >
                        {checkingPix ? "Verificando..." : "Já paguei — verificar confirmação"}
                      </button>
                    </>
                  ) : (
                    <div className="p-5 bg-emerald-50 dark:bg-emerald-950/20 rounded-2xl border border-emerald-150 dark:border-emerald-900/40 text-center space-y-3">
                      <CheckCircle2 className="w-12 h-12 text-emerald-600 dark:text-emerald-400 mx-auto" />
                      <h4 className="text-sm font-bold text-emerald-800 dark:text-emerald-400">
                        Pagamento confirmado! 
                      </h4>
                      <p className="text-[11px] text-gray-500 dark:text-gray-400 leading-relaxed">
                        O Mercado Pago confirmou seu PIX e o pedido entrou em separação.
                      </p>
                      <button
                        onClick={() => setShowPaymentModal(false)}
                        className="w-full bg-[#1565C0] hover:bg-[#1565C0]/90 text-white font-bold py-2 rounded-xl text-xs cursor-pointer transition-all"
                      >
                        Visualizar Meus Pedidos
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                /* Payment OnDelivery Modal Content */
                <div className="space-y-4">
                  <div className="p-4 bg-amber-50 dark:bg-amber-950/15 border border-amber-100 dark:border-amber-900/30 rounded-2xl text-left space-y-1.5">
                    <h4 className="text-xs font-bold text-amber-800 dark:text-amber-400 flex items-center gap-1.5">
                      Pagamento na Entrega Selecionado
                    </h4>
                    <p className="text-[10px] text-gray-500 dark:text-gray-400 leading-normal">
                      O seu pedido será processado imediatamente e o pagamento deverá ser realizado apenas no momento em que receber ou retirar os produtos.
                    </p>
                  </div>

                  <div className="p-3.5 bg-gray-50 dark:bg-gray-800 rounded-2xl border border-gray-150 dark:border-gray-700 text-left text-xs space-y-2">
                    <div className="flex justify-between">
                      <span className="text-gray-400">Valor a ser Pago:</span>
                      <span className="font-bold text-gray-900 dark:text-white">R$ {placedOrder.total.toFixed(2)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-gray-400">Meio de Entrega:</span>
                      <span className="font-bold text-gray-900 dark:text-white">{placedOrder.deliveryOption}</span>
                    </div>
                    <div className="border-t border-gray-200 dark:border-gray-700 pt-2 text-[10px] text-gray-400 leading-snug">
                      <Lightbulb className="w-4 h-4 inline -mt-0.5 text-amber-500" aria-hidden="true" /> <strong>Dica:</strong> Nosso entregador leva maquininha de cartão portátil. Aceitamos dinheiro, PIX ou cartões de débito/crédito na maquininha!
                    </div>
                  </div>

                  <button
                    onClick={() => setShowPaymentModal(false)}
                    className="w-full bg-[#1565C0] hover:bg-[#1565C0]/90 text-white font-extrabold py-3 rounded-xl text-xs cursor-pointer transition-all active:scale-95 shadow-sm"
                  >
                    Entendido, Acompanhar Pedido
                  </button>
                </div>
              )}

              <div className="text-[9px] text-gray-400 dark:text-gray-500 pt-2 flex justify-center items-center gap-1 border-t border-gray-100 dark:border-gray-800/80">
                <ShieldCheck className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                <span>Transação criptografada com alta segurança (SSL/TLS).</span>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
};
