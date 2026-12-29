import React, { useState } from 'react';
import { useApp } from '../context/AppContext';
import { Product, CATEGORIES } from '../types';
import { CheckCircle2, Clock, FileText, Package, Pencil, Plus, Trash2, X } from 'lucide-react';

/**
 * Painel de administração (produtos, pedidos e cupons).
 * Usado SOMENTE pelo aplicativo de administração (/admin) — nunca pelo app do cliente.
 */
export const AdminPanel: React.FC = () => {
  const { products, addProduct, updateProduct, deleteProduct, orders, confirmPixPayment, updateOrderStatus, coupons, addCoupon, toggleCouponStatus, deleteCoupon } = useApp();
  const [section, setSection] = useState<'products' | 'orders'>('products');

  // Cupons (admin): gerenciados no servidor via API.
  const [couponForm, setCouponForm] = useState({ code: '', discountType: 'percent' as 'percent' | 'fixed', value: '', minPurchase: '' });
  const [couponMsg, setCouponMsg] = useState('');
  const handleCreateCoupon = async (e: React.FormEvent) => {
    e.preventDefault();
    setCouponMsg('');
    try {
      await addCoupon({
        code: couponForm.code.trim().toUpperCase(),
        discountType: couponForm.discountType,
        value: Number(couponForm.value),
        minPurchase: Number(couponForm.minPurchase || 0),
        isActive: true,
      });
      setCouponForm({ code: '', discountType: 'percent', value: '', minPurchase: '' });
      setCouponMsg('Cupom criado no servidor.');
    } catch (err: any) {
      setCouponMsg(err?.message || 'Não foi possível criar o cupom.');
    }
  };

  // Produtos: cadastro/edição/exclusão via API (só admin no servidor).
  const emptyProductForm = { name: '', description: '', brand: '', price: '', promoPrice: '', stock: '', category: CATEGORIES[0] || 'Outros', code: '', image: '' };
  const [productForm, setProductForm] = useState(emptyProductForm);
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [productMsg, setProductMsg] = useState('');
  const [productSearch, setProductSearch] = useState('');

  const startEditProduct = (p: Product) => {
    setEditingProduct(p);
    setProductForm({
      name: p.name, description: p.description, brand: p.brand,
      price: String(p.price), promoPrice: p.promoPrice ? String(p.promoPrice) : '',
      stock: String(p.stock), category: p.category, code: p.code, image: p.image,
    });
    setProductMsg('');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const cancelEditProduct = () => {
    setEditingProduct(null);
    setProductForm(emptyProductForm);
    setProductMsg('');
  };

  const handleSaveProduct = (e: React.FormEvent) => {
    e.preventDefault();
    const data = {
      name: productForm.name.trim(),
      description: productForm.description.trim(),
      brand: productForm.brand.trim(),
      price: Number(productForm.price),
      promoPrice: productForm.promoPrice ? Number(productForm.promoPrice) : undefined,
      stock: Math.max(0, Math.floor(Number(productForm.stock || 0))),
      category: productForm.category,
      code: productForm.code.trim(),
      image: productForm.image.trim(),
    };
    if (!data.name || !(data.price > 0)) {
      setProductMsg('Informe nome e preço válido do produto.');
      return;
    }
    if (editingProduct) {
      updateProduct({ ...editingProduct, ...data });
      setProductMsg(`Produto "${data.name}" atualizado.`);
    } else {
      addProduct(data);
      setProductMsg(`Produto "${data.name}" cadastrado.`);
    }
    setEditingProduct(null);
    setProductForm(emptyProductForm);
  };

  const handleDeleteProduct = (p: Product) => {
    if (!window.confirm(`Excluir o produto "${p.name}" do catálogo?`)) return;
    deleteProduct(p.id);
    if (editingProduct?.id === p.id) cancelEditProduct();
    setProductMsg(`Produto "${p.name}" excluído.`);
  };

  const visibleProducts = products.filter(p =>
    p.name.toLowerCase().includes(productSearch.toLowerCase()) ||
    p.category.toLowerCase().includes(productSearch.toLowerCase()) ||
    p.code.toLowerCase().includes(productSearch.toLowerCase())
  );

  const inputClass = "w-full bg-white dark:bg-gray-900 border border-gray-300 dark:border-gray-600 px-3 py-2 rounded-xl text-sm text-gray-900 dark:text-gray-50 placeholder:text-gray-500 dark:placeholder:text-gray-400 outline-none focus:ring-2 focus:ring-amber-400/40 focus:border-amber-400";

  return (
    <div className="space-y-4 text-left">
      {/* Navegação do painel */}
      <div className="flex flex-wrap gap-1 p-1 bg-gray-100 dark:bg-gray-800 rounded-2xl text-xs font-bold w-fit" role="tablist" aria-label="Seções da administração">
        {([
          { id: 'products', label: '📦 Produtos' },
          { id: 'orders', label: '🧾 Pedidos e Cupons' },
        ] as const).map(tab => (
          <button
            key={tab.id}
            type="button"
            onClick={() => setSection(tab.id)}
            className={`px-4 py-2 rounded-xl transition-all cursor-pointer ${section === tab.id ? 'bg-amber-400 text-slate-900 shadow-xs' : 'text-gray-600 hover:text-gray-800 dark:text-gray-300 dark:hover:text-white'}`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {section === 'products' && (
        <div className="space-y-4">
          <form onSubmit={handleSaveProduct} className="bg-white dark:bg-gray-800 p-4 sm:p-5 rounded-3xl border border-slate-100 dark:border-gray-700 space-y-3">
            <h3 className="text-sm font-bold text-gray-900 dark:text-white uppercase tracking-tight flex items-center gap-1.5">
              <Package className="w-4 h-4 text-amber-500" />
              {editingProduct ? `Editar produto: ${editingProduct.name}` : 'Cadastrar novo produto'}
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input value={productForm.name} onChange={e => setProductForm(f => ({ ...f, name: e.target.value }))} placeholder="Nome do produto *" required className={inputClass} />
              <input value={productForm.brand} onChange={e => setProductForm(f => ({ ...f, brand: e.target.value }))} placeholder="Marca" className={inputClass} />
              <input value={productForm.price} onChange={e => setProductForm(f => ({ ...f, price: e.target.value }))} placeholder="Preço R$ *" type="number" min="0" step="0.01" required className={inputClass} />
              <input value={productForm.promoPrice} onChange={e => setProductForm(f => ({ ...f, promoPrice: e.target.value }))} placeholder="Preço promocional R$ (opcional)" type="number" min="0" step="0.01" className={inputClass} />
              <input value={productForm.stock} onChange={e => setProductForm(f => ({ ...f, stock: e.target.value }))} placeholder="Estoque (unidades)" type="number" min="0" step="1" className={inputClass} />
              <select value={productForm.category} onChange={e => setProductForm(f => ({ ...f, category: e.target.value }))} className={inputClass}>
                {CATEGORIES.map(cat => <option key={cat} value={cat}>{cat}</option>)}
                {!CATEGORIES.includes(productForm.category) && <option value={productForm.category}>{productForm.category}</option>}
              </select>
              <input value={productForm.code} onChange={e => setProductForm(f => ({ ...f, code: e.target.value }))} placeholder="Código/SKU" className={inputClass} />
              <input value={productForm.image} onChange={e => setProductForm(f => ({ ...f, image: e.target.value }))} placeholder="URL da imagem" type="url" className={inputClass} />
            </div>
            <textarea value={productForm.description} onChange={e => setProductForm(f => ({ ...f, description: e.target.value }))} placeholder="Descrição do produto" rows={3} className={inputClass} />
            {productMsg && <p className="text-[11px] font-bold text-gray-500 dark:text-gray-400">{productMsg}</p>}
            <div className="flex gap-2">
              <button type="submit" className="bg-amber-400 hover:bg-amber-300 text-slate-900 font-extrabold px-5 py-2.5 rounded-xl text-xs flex items-center gap-1.5 cursor-pointer transition-all active:scale-95">
                {editingProduct ? <Pencil className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
                {editingProduct ? 'Salvar alterações' : 'Cadastrar produto'}
              </button>
              {editingProduct && (
                <button type="button" onClick={cancelEditProduct} className="bg-gray-100 hover:bg-gray-200 dark:bg-gray-700 dark:hover:bg-gray-600 text-gray-700 dark:text-gray-200 font-bold px-4 py-2.5 rounded-xl text-xs flex items-center gap-1.5 cursor-pointer">
                  <X className="w-4 h-4" /> Cancelar edição
                </button>
              )}
            </div>
          </form>

          <div className="bg-white dark:bg-gray-800 p-4 rounded-3xl border border-slate-100 dark:border-gray-700 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-bold text-gray-800 dark:text-white uppercase tracking-tight">Produtos cadastrados ({products.length})</h4>
              <input value={productSearch} onChange={e => setProductSearch(e.target.value)} placeholder="Buscar por nome, categoria ou código" className={`${inputClass} sm:w-72`} />
            </div>
            {visibleProducts.length === 0 ? (
              <p className="text-[11px] text-gray-400">Nenhum produto encontrado.</p>
            ) : (
              <div className="space-y-1.5">
                {visibleProducts.map(p => (
                  <div key={p.id} className="flex flex-wrap items-center gap-3 bg-gray-50 dark:bg-gray-900/60 border border-gray-100 dark:border-gray-800 rounded-xl px-3 py-2 text-xs">
                    {p.image ? <img src={p.image} alt={p.name} className="w-10 h-10 object-cover rounded-lg shrink-0" /> : <span className="text-xl shrink-0">📦</span>}
                    <span className="flex-1 min-w-40">
                      <span className="font-bold text-gray-800 dark:text-white block">{p.name}</span>
                      <span className="text-gray-500">{p.category} • {p.code || 'sem código'} • estoque: {p.stock}</span>
                    </span>
                    <span className="font-bold text-[#1565C0] dark:text-blue-400">R$ {(p.promoPrice || p.price).toFixed(2)}</span>
                    <span className="flex gap-1.5">
                      <button type="button" onClick={() => startEditProduct(p)} className="bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 px-2.5 py-1 rounded-lg text-[10px] font-bold cursor-pointer flex items-center gap-1"><Pencil className="w-3 h-3" /> Editar</button>
                      <button type="button" onClick={() => handleDeleteProduct(p)} className="bg-red-50 hover:bg-red-100 text-red-600 px-2.5 py-1 rounded-lg text-[10px] font-bold cursor-pointer flex items-center gap-1"><Trash2 className="w-3 h-3" /> Excluir</button>
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {section === 'orders' && (
          <div className="space-y-4">
            <div className="bg-amber-500/10 border border-amber-500/20 p-4 rounded-3xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-amber-700 dark:text-amber-400 uppercase tracking-tight flex items-center gap-1.5">
                  🛡️ Painel de Controle de Vendas & Recebíveis
                </h3>
                <p className="text-[11px] text-gray-500 dark:text-gray-400 leading-relaxed">
                  Gerencie pedidos e cupons. PIX do Mercado Pago confirma sozinho pelo webhook; confirmação manual é só para casos excepcionais.
                </p>
              </div>
              <div className="flex gap-2">
                <div className="bg-white dark:bg-gray-800 p-2.5 rounded-xl border border-gray-150 dark:border-gray-700 text-center shadow-2xs">
                  <p className="text-[8px] uppercase font-bold text-gray-400">Pendentes</p>
                  <p className="text-base font-black text-amber-500">{orders.filter(o => o.status === 'Pendente').length}</p>
                </div>
                <div className="bg-white dark:bg-gray-800 p-2.5 rounded-xl border border-gray-150 dark:border-gray-700 text-center shadow-2xs">
                  <p className="text-[8px] uppercase font-bold text-gray-400">Faturando PIX</p>
                  <p className="text-base font-black text-blue-500">{orders.filter(o => o.paymentMethod === 'PIX' && !o.pixConfirmed).length}</p>
                </div>
              </div>
            </div>


            {/* Cupons: tabela no Supabase, gerenciada via API (só admin) */}
            <div className="bg-white dark:bg-gray-800 p-4 rounded-3xl border border-slate-100 dark:border-gray-700 space-y-3">
              <h4 className="text-xs font-bold text-gray-800 dark:text-white uppercase tracking-tight">🏷️ Cupons de Desconto (servidor)</h4>
              <form onSubmit={handleCreateCoupon} className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                <input value={couponForm.code} onChange={e => setCouponForm(f => ({ ...f, code: e.target.value.toUpperCase() }))} placeholder="CÓDIGO" required className="bg-gray-50 dark:bg-gray-900 border border-slate-100 dark:border-gray-700 px-3 py-2 rounded-xl text-xs uppercase outline-none" />
                <select value={couponForm.discountType} onChange={e => setCouponForm(f => ({ ...f, discountType: e.target.value as 'percent' | 'fixed' }))} className="bg-gray-50 dark:bg-gray-900 border border-slate-100 dark:border-gray-700 px-3 py-2 rounded-xl text-xs outline-none">
                  <option value="percent">% desconto</option>
                  <option value="fixed">R$ desconto</option>
                </select>
                <input value={couponForm.value} onChange={e => setCouponForm(f => ({ ...f, value: e.target.value }))} placeholder="Valor" type="number" min="0" step="0.01" required className="bg-gray-50 dark:bg-gray-900 border border-slate-100 dark:border-gray-700 px-3 py-2 rounded-xl text-xs outline-none" />
                <input value={couponForm.minPurchase} onChange={e => setCouponForm(f => ({ ...f, minPurchase: e.target.value }))} placeholder="Compra mínima R$" type="number" min="0" step="0.01" className="bg-gray-50 dark:bg-gray-900 border border-slate-100 dark:border-gray-700 px-3 py-2 rounded-xl text-xs outline-none" />
                <button type="submit" className="bg-[#1565C0] hover:bg-[#1565C0]/90 text-white font-bold px-4 py-2 rounded-xl text-xs cursor-pointer">Criar cupom</button>
              </form>
              {couponMsg && <p className="text-[10px] font-bold text-gray-500">{couponMsg}</p>}
              {coupons.length === 0 ? (
                <p className="text-[11px] text-gray-400">Nenhum cupom carregado do servidor.</p>
              ) : (
                <div className="space-y-1.5">
                  {coupons.map(coupon => (
                    <div key={coupon.code} className="flex flex-wrap items-center justify-between gap-2 bg-gray-50 dark:bg-gray-900/60 border border-gray-100 dark:border-gray-800 rounded-xl px-3 py-2 text-xs">
                      <span className="font-bold text-gray-800 dark:text-white">{coupon.code}</span>
                      <span className="text-gray-500">
                        {coupon.discountType === 'percent' ? `${coupon.value}%` : `R$ ${coupon.value.toFixed(2)}`}
                        {coupon.minPurchase > 0 ? ` acima de R$ ${coupon.minPurchase.toFixed(2)}` : ''}
                        {` • usos: ${coupon.redemptionCount ?? 0}${coupon.maxRedemptions ? `/${coupon.maxRedemptions}` : ''}`}
                      </span>
                      <span className={coupon.isActive ? 'text-emerald-600 font-bold' : 'text-red-500 font-bold'}>
                        {coupon.isActive ? 'Ativo' : 'Inativo'}
                      </span>
                      <span className="flex gap-1.5">
                        <button onClick={() => toggleCouponStatus(coupon.code).catch(err => setCouponMsg(err?.message || 'Erro ao alterar cupom.'))} className="bg-gray-100 hover:bg-gray-200 dark:bg-gray-800 px-2.5 py-1 rounded-lg text-[10px] font-bold cursor-pointer">
                          {coupon.isActive ? 'Desativar' : 'Ativar'}
                        </button>
                        <button onClick={() => deleteCoupon(coupon.code).catch(err => setCouponMsg(err?.message || 'Erro ao remover cupom.'))} className="bg-red-50 hover:bg-red-100 text-red-600 px-2.5 py-1 rounded-lg text-[10px] font-bold cursor-pointer">
                          Excluir
                        </button>
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {orders.length === 0 ? (
              <div className="text-center py-10 bg-white dark:bg-gray-800 rounded-3xl border border-gray-150">
                <span className="text-2xl">📦</span>
                <p className="text-xs text-gray-400 mt-2">Nenhum pedido cadastrado no servidor.</p>
              </div>
            ) : (
              <div className="space-y-3">
                {orders.slice().reverse().map(order => {
                  const hasReceipt = !!order.pixReceipt;
                  const isPixPending = order.paymentMethod === 'PIX' && !order.pixConfirmed;
                  
                  let statusColor = "bg-blue-100 text-blue-800 border-blue-200";
                  if (order.status === 'Preparando') statusColor = "bg-amber-100 text-amber-800 border-amber-200";
                  if (order.status === 'Enviado') statusColor = "bg-purple-100 text-purple-800 border-purple-200";
                  if (order.status === 'Entregue') statusColor = "bg-emerald-100 text-emerald-800 border-emerald-200";

                  return (
                    <div 
                      key={order.id} 
                      className={`bg-white dark:bg-gray-800 p-4 rounded-3xl border shadow-xs space-y-3 transition-all ${
                        isPixPending && hasReceipt 
                          ? 'border-amber-400 ring-2 ring-amber-400/20' 
                          : 'border-slate-100 dark:border-gray-700'
                      }`}
                    >
                      {/* Top Row: Order metadata */}
                      <div className="flex flex-wrap justify-between items-center gap-2 border-b border-gray-100 dark:border-gray-700 pb-2.5 text-xs">
                        <div className="flex items-center gap-2">
                          <span className="font-extrabold text-gray-900 dark:text-white">{order.id}</span>
                          <span className="text-gray-300">|</span>
                          <span className="text-gray-500">{order.date}</span>
                          {order.paymentMethod === 'PIX' && (
                            <span className="bg-[#1565C0] text-white text-[9px] font-black px-1.5 py-0.2 rounded uppercase">
                              PIX
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <span className={`px-2 py-0.2 rounded-md font-bold text-[9px] uppercase border ${statusColor}`}>
                            {order.status}
                          </span>
                          {order.paymentMethod === 'PIX' && (
                            <span className={`px-2 py-0.2 rounded-md font-bold text-[9px] uppercase border ${
                              order.pixConfirmed 
                                ? 'bg-emerald-100 text-emerald-800 border-emerald-200' 
                                : 'bg-red-100 text-red-800 border-red-200'
                            }`}>
                              {order.pixConfirmed ? "✓ PIX Confirmado" : "⏳ PIX Pendente"}
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Purchased items */}
                      <div className="space-y-1 py-1 text-xs text-gray-700 dark:text-gray-300">
                        {order.items.map((item, index) => (
                          <div key={index} className="flex justify-between font-medium">
                            <span>{item.quantity}x {item.product.name}</span>
                            <span className="font-mono text-gray-400">R$ {((item.product.promoPrice || item.product.price) * item.quantity).toFixed(2)}</span>
                          </div>
                        ))}
                        <div className="flex justify-between border-t border-gray-100 dark:border-gray-700 pt-1.5 font-bold text-gray-900 dark:text-white mt-1">
                          <span>Valor Total do Pedido:</span>
                          <span className="text-sm text-[#1565C0] dark:text-blue-400">R$ {order.total.toFixed(2)}</span>
                        </div>
                      </div>

                      {/* Delivery Address */}
                      <div className="bg-slate-50 dark:bg-gray-850 p-2.5 rounded-xl text-[11px] text-gray-600 dark:text-gray-400 space-y-1">
                        <strong className="text-gray-800 dark:text-gray-200 uppercase tracking-wider text-[9px] block">Endereço do Cliente</strong>
                        <p>{order.address.street}, Nº {order.address.number} - {order.address.city}/{order.address.state}</p>
                      </div>

                      {/* PIX receipt verification area */}
                      {order.paymentMethod === 'PIX' && (
                        <div className="border-t border-gray-100 dark:border-gray-700 pt-3 space-y-3 text-xs">
                          {hasReceipt ? (
                            <div className="space-y-2.5 bg-amber-500/5 p-3 rounded-2xl border border-amber-300/40 text-left">
                              <div className="flex items-center gap-2">
                                <FileText className="w-5 h-5 text-amber-500" />
                                <div>
                                  <h4 className="font-bold text-gray-800 dark:text-gray-200">Comprovante de Transferência Anexado</h4>
                                  <p className="text-[10px] text-gray-400">Análise manual requerida para liquidação</p>
                                </div>
                              </div>
                              
                              <div className="text-[10px] text-gray-500 space-y-1">
                                <div>Status do pagamento: <span className="font-bold">{order.paymentStatus || (order.pixConfirmed ? 'approved' : 'pending')}</span></div>
                                {order.paymentId && <div>ID Mercado Pago: <span className="font-mono font-bold">{order.paymentId}</span></div>}
                                <div>Valor do pedido: <span className="font-bold text-emerald-600">R$ {order.total.toFixed(2)}</span></div>
                                {order.pixReceipt && order.pixReceipt.startsWith("data:image/") && (
                                  <div className="border border-gray-100 dark:border-gray-800 rounded-lg overflow-hidden mt-2">
                                    <img src={order.pixReceipt} alt="Comprovante enviado pelo cliente" className="w-full max-h-36 object-contain" />
                                  </div>
                                )}
                              </div>

                              {!order.pixConfirmed ? (
                                <button
                                  onClick={() => confirmPixPayment(order.id)}
                                  className="w-full sm:w-auto bg-emerald-600 hover:bg-emerald-500 text-white font-extrabold px-4 py-2 rounded-xl text-xs flex items-center justify-center gap-1.5 cursor-pointer shadow-md shadow-emerald-500/10 hover:shadow-emerald-500/20 active:scale-98 transition-all"
                                >
                                  <CheckCircle2 className="w-4 h-4" />
                                  Confirmar PIX manualmente & Liberar Pedido
                                </button>
                              ) : (
                                <div className="text-emerald-600 dark:text-emerald-400 font-extrabold flex items-center gap-1.5 text-xs">
                                  <CheckCircle2 className="w-4 h-4" /> Pagamento Confirmado em Conta Bancária!
                                </div>
                              )}
                            </div>
                          ) : (
                            <div className="bg-gray-50 dark:bg-gray-850 p-3 rounded-2xl text-[10px] text-gray-400 flex items-center gap-2">
                              <Clock className="w-4 h-4 text-gray-300" />
                              <span>Aguardando confirmação automática do Mercado Pago (webhook). Nenhum comprovante é necessário.</span>
                            </div>
                          )}
                        </div>
                      )}

                      {/* General status change action dropdown for the manager */}
                      {(!isPixPending || order.pixConfirmed) && (
                        <div className="border-t border-gray-100 dark:border-gray-700 pt-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="text-gray-400 font-medium">Alterar Status do Pedido:</span>
                          <div className="flex gap-1.5">
                            {(['Pendente', 'Preparando', 'Enviado', 'Entregue'] as const).map(st => (
                              <button
                                key={st}
                                onClick={() => updateOrderStatus(order.id, st)}
                                className={`px-2 py-1 rounded-lg text-[10px] font-bold cursor-pointer transition-colors ${
                                  order.status === st 
                                    ? 'bg-[#1565C0] text-white shadow-xs' 
                                    : 'bg-gray-100 hover:bg-gray-200 dark:bg-gray-750 dark:hover:bg-gray-700 text-gray-600 dark:text-gray-300'
                                }`}
                              >
                                {st}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
      )}
    </div>
  );
};
