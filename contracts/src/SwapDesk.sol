// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @title ChainChat Swap Desk
/// @notice Peer-to-peer token swaps that are offered in a chat and settled on-chain (SDD §6.9).
///         The maker locks what they give in this contract; whoever accepts pays the maker and receives the
///         locked asset in the same transaction. Either both transfers happen or neither does, so neither side
///         has to trust the other — or the chat server.
///         Version 2 adds partial fills, so open orders form a small order book (SDD §6.11): a taker can buy any
///         part of an offer at the maker's price, and the rest stays open for others. Version 3 adds fillOrders,
///         which takes parts of several orders of one pair in a single transaction — how a market order is settled
///         after the matching engine has picked the best prices.
/// @dev `address(0)` stands for the chain's native ETH. There is no owner and no fee.
///      Rounding always favours the maker: a partial fill pays the maker's price rounded up, and the fill that
///      empties an order pays exactly what is still owed, so a fully filled order pays the maker `buyAmount`.
contract SwapDesk is ReentrancyGuard {
    using SafeERC20 for IERC20;

    enum Status {
        None,
        Open, // also partly filled: sellRemaining < sellAmount
        Filled, // nothing left
        Cancelled // the rest was returned to the maker
    }

    /// @notice Lets tools tell this contract from version 1, which only had whole fills.
    uint256 public constant VERSION = 3;

    struct Order {
        address maker;
        address taker; // the most recent taker
        address sellToken; // what the maker gives (locked here while the order is open)
        uint256 sellAmount; // as offered; the price is buyAmount / sellAmount
        address buyToken; // what the maker wants in return
        uint256 buyAmount;
        uint64 expiry; // unix time after which the order can no longer be filled
        Status status;
        uint256 sellRemaining; // still locked here and for sale
        uint256 buyRemaining; // still owed to the maker for sellRemaining
    }

    /// @notice Number of orders ever created; order ids are 1..orderCount.
    uint256 public orderCount;
    mapping(uint256 id => Order) private _orders;

    event OrderCreated(
        uint256 indexed id,
        address indexed maker,
        address sellToken,
        uint256 sellAmount,
        address buyToken,
        uint256 buyAmount,
        uint64 expiry
    );
    /// @notice One fill (a trade): the taker received `sellAmount` and paid `buyAmount`; `sellRemaining` is left.
    event OrderFilled(
        uint256 indexed id,
        address indexed maker,
        address indexed taker,
        uint256 sellAmount,
        uint256 buyAmount,
        uint256 sellRemaining
    );
    /// @notice The order was withdrawn and `refunded` of the sell asset went back to the maker.
    event OrderCancelled(uint256 indexed id, address indexed maker, uint256 refunded);

    error InvalidAmount();
    error SameAsset();
    error InvalidExpiry();
    error WrongValue(uint256 expected, uint256 sent);
    error UnknownOrder(uint256 id);
    error OrderNotOpen(uint256 id);
    error OrderExpired(uint256 id);
    error NotMaker();
    error OwnOrder();
    error EthTransferFailed();
    error FillTooSmall();
    error FillTooLarge(uint256 sellRemaining);
    error RemainderTooSmall();
    error EmptyBatch();
    error MixedPairs();
    error PriceAboveLimit(uint256 total, uint256 maxPay);

    /// @notice Offers `sellAmount` of `sellToken` for `buyAmount` of `buyToken` and locks the offered asset here.
    /// @dev For a token, approve this contract first; for ETH, send exactly `sellAmount` with the call.
    /// @return id The id of the new order.
    function createOrder(address sellToken, uint256 sellAmount, address buyToken, uint256 buyAmount, uint64 expiry)
        external
        payable
        nonReentrant
        returns (uint256 id)
    {
        if (sellAmount == 0 || buyAmount == 0) revert InvalidAmount();
        if (sellToken == buyToken) revert SameAsset();
        if (expiry <= block.timestamp) revert InvalidExpiry();

        id = ++orderCount;
        _orders[id] = Order({
            maker: msg.sender,
            taker: address(0),
            sellToken: sellToken,
            sellAmount: sellAmount,
            buyToken: buyToken,
            buyAmount: buyAmount,
            expiry: expiry,
            status: Status.Open,
            sellRemaining: sellAmount,
            buyRemaining: buyAmount
        });

        _collect(sellToken, msg.sender, address(this), sellAmount);
        emit OrderCreated(id, msg.sender, sellToken, sellAmount, buyToken, buyAmount, expiry);
    }

    /// @notice Buys `sellAmount` of an open order — all of what is left, or a part of it: pays the maker and
    ///         receives that much of the locked asset, atomically.
    /// @dev Pay what quote(id, sellAmount) returns: for a token approve this contract first, for ETH send exactly
    ///      that much with the call.
    function fillOrder(uint256 id, uint256 sellAmount) external payable nonReentrant {
        (Order storage order, uint256 buyAmount) = _take(id, sellAmount);
        _collect(order.buyToken, msg.sender, order.maker, buyAmount);
        _send(order.sellToken, msg.sender, sellAmount);
        emit OrderFilled(id, order.maker, msg.sender, sellAmount, buyAmount, order.sellRemaining);
    }

    /// @notice Buys `sellAmounts[i]` of order `ids[i]` for every i, atomically: all fills happen, or none. Every
    ///         order must trade the same pair. Reverts if the total payment would exceed `maxPay`.
    /// @dev For a token approve this contract for `maxPay` first; for ETH send at least the total — whatever is
    ///      not needed comes back. Each maker is paid their own price, exactly as with fillOrder.
    /// @return paid What the taker paid in total. @return received What the taker received in total.
    function fillOrders(uint256[] calldata ids, uint256[] calldata sellAmounts, uint256 maxPay)
        external
        payable
        nonReentrant
        returns (uint256 paid, uint256 received)
    {
        if (ids.length == 0 || ids.length != sellAmounts.length) revert EmptyBatch();
        address sellToken = _orders[ids[0]].sellToken;
        address buyToken = _orders[ids[0]].buyToken;
        bool payInEth = buyToken == address(0);
        if (!payInEth && msg.value != 0) revert WrongValue(0, msg.value);

        for (uint256 i = 0; i < ids.length; i++) {
            (Order storage order, uint256 buyAmount) = _take(ids[i], sellAmounts[i]);
            if (order.sellToken != sellToken || order.buyToken != buyToken) revert MixedPairs();
            paid += buyAmount;
            received += sellAmounts[i];

            if (payInEth) {
                if (paid > msg.value) revert WrongValue(paid, msg.value);
                _send(address(0), order.maker, buyAmount);
            } else {
                IERC20(buyToken).safeTransferFrom(msg.sender, order.maker, buyAmount);
            }
            emit OrderFilled(ids[i], order.maker, msg.sender, sellAmounts[i], buyAmount, order.sellRemaining);
        }
        if (paid > maxPay) revert PriceAboveLimit(paid, maxPay);

        _send(sellToken, msg.sender, received);
        if (payInEth && msg.value > paid) _send(address(0), msg.sender, msg.value - paid);
    }

    /// @notice Withdraws an open order and returns what is left of the locked asset to the maker. Also works
    ///         after it expired.
    function cancelOrder(uint256 id) external nonReentrant {
        Order storage order = _open(id);
        if (msg.sender != order.maker) revert NotMaker();

        uint256 refund = order.sellRemaining;
        order.status = Status.Cancelled;
        order.sellRemaining = 0;
        order.buyRemaining = 0;
        _send(order.sellToken, order.maker, refund);
        emit OrderCancelled(id, order.maker, refund);
    }

    /// @notice What a taker pays for `sellAmount` of an open order.
    function quote(uint256 id, uint256 sellAmount) external view returns (uint256 buyAmount) {
        return _price(_open(id), sellAmount);
    }

    function getOrder(uint256 id) external view returns (Order memory) {
        Order memory order = _orders[id];
        if (order.status == Status.None) revert UnknownOrder(id);
        return order;
    }

    /// @notice True while the order is open and has not expired.
    function isFillable(uint256 id) external view returns (bool) {
        Order storage order = _orders[id];
        return order.status == Status.Open && block.timestamp <= order.expiry;
    }

    /// @dev Checks and books a fill of `sellAmount` of order `id` by the caller; transfers are left to the caller.
    function _take(uint256 id, uint256 sellAmount) private returns (Order storage order, uint256 buyAmount) {
        order = _open(id);
        if (block.timestamp > order.expiry) revert OrderExpired(id);
        if (msg.sender == order.maker) revert OwnOrder();
        buyAmount = _price(order, sellAmount);

        order.sellRemaining -= sellAmount;
        order.buyRemaining -= buyAmount;
        order.taker = msg.sender;
        if (order.sellRemaining == 0) order.status = Status.Filled;
    }

    /// @dev The payment for `sellAmount`. The fill that empties the order pays exactly what is still owed. A partial
    ///      fill pays the maker's price, rounded up, and must leave something owed for the rest — otherwise the
    ///      last bit of the order would be free.
    function _price(Order storage order, uint256 sellAmount) private view returns (uint256 buyAmount) {
        if (sellAmount == 0) revert FillTooSmall();
        if (sellAmount > order.sellRemaining) revert FillTooLarge(order.sellRemaining);
        if (sellAmount == order.sellRemaining) return order.buyRemaining;

        buyAmount = Math.mulDiv(sellAmount, order.buyAmount, order.sellAmount, Math.Rounding.Ceil);
        if (buyAmount >= order.buyRemaining) revert RemainderTooSmall();
    }

    function _open(uint256 id) private view returns (Order storage order) {
        order = _orders[id];
        if (order.status == Status.None) revert UnknownOrder(id);
        if (order.status != Status.Open) revert OrderNotOpen(id);
    }

    /// @dev Takes `amount` of `token` from the caller and delivers it to `to`: ETH must arrive with the call,
    ///      a token is pulled with the caller's approval.
    function _collect(address token, address from, address to, uint256 amount) private {
        if (token == address(0)) {
            if (msg.value != amount) revert WrongValue(amount, msg.value);
            if (to != address(this)) _send(address(0), to, amount);
        } else {
            if (msg.value != 0) revert WrongValue(0, msg.value);
            IERC20(token).safeTransferFrom(from, to, amount);
        }
    }

    function _send(address token, address to, uint256 amount) private {
        if (token == address(0)) {
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert EthTransferFailed();
        } else {
            IERC20(token).safeTransfer(to, amount);
        }
    }
}
